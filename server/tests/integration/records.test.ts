/**
 * Integration Test: the company map end to end (light ontology 4-1 / 4-2,
 * `.claude/rules/records.md`) — real bare repository with the real push
 * checker, real git smart HTTP for a member's push, the records API.
 *
 * Guards:
 * - the feature is off until an owner/admin turns it on (members cannot);
 * - turning it on indexes the repository in full (type definitions + record
 *   files found by git grep), and a member's accepted push over git-http is
 *   indexed from its diff without anyone asking (afterPush);
 * - only owners/admins may change `.acb/types/` (a member's push is refused
 *   in [PROTECTED_CONFIG], the repository unchanged);
 * - for owners too, a definition change that removes a state is refused
 *   (reason line under the path), and so is one that drops `place_follows`;
 *   adding either with a higher version, and deleting a definition, are
 *   accepted;
 * - a task is a server record: an attached file version is checked against
 *   the repository; a company's own file-backed type gets its milestone line
 *   committed through the push checker;
 * - a decision is a server record: nothing is committed, the same key
 *   records once, and a file claiming `type: decision` stays an ordinary
 *   file (reported, not indexed).
 * - a type a migration retired (the run table, read through composition.ts) takes no new definition from a
 *   push, even an additive one: the index reports `retired_type` and keeps the version in force.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { AddressInfo } from 'net'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { CORE_TYPE_FILES, TASK_VERSION } from '../../../shared/core/core-types'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

const CO = 'rec-co'
let workDir: string
let bare: string
let clone: string
let origin: string
let server: { close: () => void }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any

const DEAL = (version: number, states: string) => `---
label: 商談
version: ${version}
fields:
  title: { label: 件名, kind: text, source: file }
links:
  customer: { label: 顧客, target: customer, cardinality: one }
states: ${states}
---
`
const CUSTOMER = '---\nlabel: 顧客\nversion: 1\nstates: []\n---\n'
const record = (id: string, type: string, title: string, links = '') => `---\nid: ${id}\ntype: ${type}\n${links ? `links:\n${links}` : ''}---\n# ${title}\n\n${title} の要約。\n`

function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, { stdio: 'pipe', ...(cwd ? { cwd } : {}) }).toString()
}
function write(rel: string, content: string) {
  const full = join(clone, rel)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}
function commit(message: string) {
  git(['add', '-A'], clone)
  git(['commit', '-q', '--no-verify', '-m', message], clone)
}
/** Local push as a role (the hook reads ACB_PUSHER_ROLE as git-http sets it). */
function pushAs(role: string): { ok: boolean; output: string } {
  const env = { ...process.env, ACB_PUSHER_ROLE: role }
  const r = spawnSync('git', ['push', bare, 'HEAD:main'], { cwd: clone, env, encoding: 'utf-8' })
  return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` }
}
/** A member's push over git smart HTTP (async: the server runs in this process). */
function pushOverHttp(token: string): Promise<{ ok: boolean; output: string }> {
  const url = `${origin.replace('http://', `http://git:${token}@`)}/api/git-http/${CO}.git`
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  for (const k of Object.keys(env)) if (k.startsWith('ACB_')) delete env[k]
  return new Promise((resolve) => {
    const p = spawn('git', ['push', url, 'HEAD:main'], { cwd: clone, env })
    let output = ''
    p.stdout.on('data', (d: Buffer) => { output += d.toString() })
    p.stderr.on('data', (d: Buffer) => { output += d.toString() })
    p.on('close', code => resolve({ ok: code === 0, output }))
  })
}
const resetToRemote = () => git(['reset', '-q', '--hard', git(['-C', bare, 'rev-parse', 'main']).trim()], clone)

async function api(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await fetch(`${origin}/api/companies/${CO}/records${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, body: await res.json() as { data?: Record<string, unknown>; code?: string } }
}
const titles = (r: { body: { data?: Record<string, unknown> } }) => ((r.body.data?.records ?? []) as Array<{ title: string }>).map(x => x.title).sort()

beforeAll(async () => {
  workDir = makeTempDir('acb-records-')
  const Database = (await import('better-sqlite3')).default
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  const db = dbModule.db
  const now = new Date().toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', now, now)
  for (const [user, role] of [['u-owner', 'owner'], ['u-member', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, now, now)
  }
  const authDb = new Database(join(process.env.DATA_DIR!, 'auth.sqlite'))
  authDb.prepare('INSERT INTO user (id, email, name) VALUES (?, ?, ?)').run('u-member', 'u-member@example.com', 'u-member')
  authDb.prepare('INSERT INTO session (id, userId, token, expiresAt) VALUES (?, ?, ?, ?)').run('s-member', 'u-member', 'tok-member', new Date(Date.now() + 3600_000).toISOString())
  authDb.close()
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)

  const { configureBareRepo } = await import('../../src/routes/git')
  bare = join(process.env.REPOS_DIR!, `${CO}.git`)
  git(['init', '-q', '--bare', '--initial-branch=main', bare])
  configureBareRepo(bare)
  clone = join(workDir, 'clone')
  git(['init', '-q', '--initial-branch=main', clone])
  git(['config', 'user.name', 'test'], clone)
  git(['config', 'user.email', 'test@example.com'], clone)
  write('.acb/types/deal.md', DEAL(1, '[open, won, lost]'))
  write('.acb/types/customer.md', CUSTOMER)
  write('営業部/顧客/A社.md', record('customer-cust0001', 'customer', 'A社'))
  write('営業部/商談/提案.md', record('deal-deal0001', 'deal', 'A社 提案', '  customer: customer-cust0001\n'))
  write('営業部/メモ.md', '# ただのメモ\n')
  commit('seed')
  const seeded = pushAs('owner')
  if (!seeded.ok) throw new Error(seeded.output)

  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const { serve } = await import('@hono/node-server')
  const { gitHttpRoute } = await import('../../src/routes/git-http')
  const { recordsRoute } = await import('../../src/routes/records')
  const app = new Hono()
  app.route('/api/git-http', gitHttpRoute)
  app.route('/api/companies/:companyId', recordsRoute)
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info: AddressInfo) => {
      origin = `http://127.0.0.1:${info.port}`
      resolve()
    })
  })
})

afterAll(() => {
  server?.close()
  rmSync(workDir, { recursive: true, force: true })
})

const owner = { companyId: CO, userId: 'u-owner', role: 'owner' }

describe('the company map, end to end', () => {
  it('is off until an owner turns it on; a member cannot', async () => {
    expect(await api('u-member', 'POST', '/query', {})).toMatchObject({ status: 404, body: { code: 'RECORDS_DISABLED' } })
    expect((await api('u-member', 'PUT', '/settings', { enabled: true })).status).toBe(403)
    expect((await api('u-owner', 'PUT', '/settings', { enabled: true })).status).toBe(200)
  })

  it('turning it on indexes the repository in full', async () => {
    await services.records.refreshIndex(owner)
    expect(titles(await api('u-member', 'POST', '/query', {}))).toEqual(['A社', 'A社 提案'])
    const types = await api('u-member', 'GET', '/types')
    expect((types.body.data?.types as Array<{ definition: { name: string } }>).map(t => t.definition.name)).toEqual(['approval', 'customer', 'deal', 'decision', 'interaction', 'meeting', 'outbound_message', 'project', 'reply_request', 'task'])
    const detail = await api('u-member', 'GET', '/item/customer-cust0001')
    expect(detail.body.data?.links).toEqual([expect.objectContaining({ name: 'customer', direction: 'in', record: expect.objectContaining({ id: 'deal-deal0001' }) })])
  })

  it('a member’s push over git-http is indexed without anyone asking', async () => {
    resetToRemote()
    write('営業部/商談/見積.md', record('deal-deal0002', 'deal', 'A社 見積', '  customer: customer-cust0001\n'))
    git(['mv', '営業部/商談/提案.md', '営業部/商談/提案書.md'], clone)
    commit('member edits')
    const pushed = await pushOverHttp('tok-member')
    expect(pushed.ok, pushed.output).toBe(true)
    let found: string[] = []
    for (let i = 0; i < 100 && found.length < 3; i++) {
      found = titles(await api('u-member', 'POST', '/query', {}))
      if (found.length < 3) await new Promise(r => setTimeout(r, 50))
    }
    expect(found).toEqual(['A社', 'A社 提案', 'A社 見積'])
    expect((await api('u-member', 'GET', '/item/deal-deal0001')).body.data?.record).toMatchObject({ path: '営業部/商談/提案書.md' })
  })

  it('only owners and admins change .acb/types/: a member’s push is refused, the repository unchanged', async () => {
    resetToRemote()
    const before = git(['-C', bare, 'rev-parse', 'main'])
    write('.acb/types/deal.md', DEAL(2, '[open, won, lost, paused]'))
    commit('member edits a type')
    const pushed = await pushOverHttp('tok-member')
    expect(pushed.ok).toBe(false)
    expect(pushed.output).toContain('[PROTECTED_CONFIG]')
    expect(pushed.output).toContain('- .acb/types/deal.md')
    expect(git(['-C', bare, 'rev-parse', 'main'])).toBe(before)
  })

  it('owners too cannot remove a state; adding one with a higher version, or deleting a definition, is accepted', async () => {
    resetToRemote()
    write('.acb/types/deal.md', DEAL(2, '[open, won]'))
    commit('remove a state')
    const refused = pushAs('owner')
    expect(refused.ok).toBe(false)
    expect(refused.output).toContain('- .acb/types/deal.md')
    expect(refused.output).toContain('状態「lost」を消す')

    resetToRemote()
    write('.acb/types/deal.md', DEAL(2, '[open, won, lost, paused]'))
    commit('add a state')
    expect(pushAs('owner').ok).toBe(true)
    unlinkSync(join(clone, '.acb/types/customer.md'))
    commit('delete a definition')
    expect(pushAs('admin').ok).toBe(true)

    await services.records.refreshIndex(owner)
    const types = await api('u-owner', 'GET', '/types')
    const list = types.body.data?.types as Array<{ definition: { name: string; states: string[] }; versions: number[] }>
    expect(list.find(t => t.definition.name === 'deal')).toMatchObject({ versions: [1, 2], definition: { states: ['open', 'won', 'lost', 'paused'] } })
    // A deleted definition stays in force (records use it) and is reported.
    expect(list.map(t => t.definition.name)).toContain('customer')
    const problems = await api('u-owner', 'GET', '/problems')
    expect(problems.body.data?.problems).toContainEqual(expect.objectContaining({ path: '.acb/types/customer.md', kind: 'type_file_removed' }))
  })

  it('a file for a core type: only the company’s own part is held — an older copy of the core’s part is accepted, taking away its own field is not', async () => {
    resetToRemote()
    const TASK = (version: number, memo: boolean) => CORE_TYPE_FILES.task.replace(/^version: \d+$/m, `version: ${version}`)
      .replace(/^fields:\n/m, `fields:\n${memo ? '  x_memo: { label: 会社のメモ, kind: text, source: server }\n' : ''}  x_keep: { label: 残す, kind: text, source: server }\n`)
    write('.acb/types/task.md', TASK(TASK_VERSION + 1, true))
    commit('a company field on the core task')
    expect(pushAs('owner').ok).toBe(true)
    // A core field and the action writing it left out, as in a copy made before the core had them.
    const older = TASK(TASK_VERSION + 2, true).replace(/^ {2}(set_purpose|purpose):.*\n/gm, '')
    expect(older).not.toContain('purpose:')
    write('.acb/types/task.md', older)
    commit('an older copy of the core part')
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    const list = (await api('u-owner', 'GET', '/types')).body.data?.types as Array<{ definition: { name: string; fields: object; actions: object } }>
    const task = list.find(t => t.definition.name === 'task')!.definition
    expect(Object.keys(task.fields)).toEqual(expect.arrayContaining(['x_memo', 'x_keep', 'purpose']))
    expect(Object.keys(task.actions)).toContain('set_purpose')

    write('.acb/types/task.md', TASK(TASK_VERSION + 3, false))
    commit('take the company field away')
    const refused = pushAs('owner')
    expect(refused.ok).toBe(false)
    expect(refused.output).toContain('欄「x_memo」を消す')
    resetToRemote()

    // What may not be added never lands, in a file there or a new one: once there, its name could not be corrected.
    for (const [type, text] of [
      ['task', TASK(TASK_VERSION + 4, true).replace('  x_keep:', '  memo: { label: 名前の決まりに合わない, kind: text, source: server }\n  x_keep:')],
      ['meeting', CORE_TYPE_FILES.meeting.replace(/^fields:\n/m, 'fields:\n  memo: { label: 名前の決まりに合わない, kind: text, source: server }\n')],
    ]) {
      write(`.acb/types/${type}.md`, text)
      commit('a name without the prefix')
      const plain = pushAs('owner')
      expect(plain.ok, type).toBe(false)
      expect(plain.output, type).toContain('x_memo')
      resetToRemote()
    }
  })

  it('owners too cannot drop place_follows (what is made next would no longer follow its parent); adding it with a higher version is accepted', async () => {
    resetToRemote()
    const EPISODE = (version: number, placeFollows: boolean) => `---
label: 収録
version: ${version}
storage: server
links:
  program: { label: 番組, target: program, cardinality: one }
states: [open]
${placeFollows ? 'place_follows: program\n' : ''}---
`
    write('.acb/types/episode.md', EPISODE(1, false))
    commit('a type without place_follows')
    expect(pushAs('owner').ok).toBe(true)
    write('.acb/types/episode.md', EPISODE(2, true))
    commit('add place_follows')
    expect(pushAs('owner').ok).toBe(true)

    write('.acb/types/episode.md', EPISODE(3, false))
    commit('drop place_follows')
    const refused = pushAs('owner')
    expect(refused.ok).toBe(false)
    expect(refused.output).toContain('- .acb/types/episode.md')
    expect(refused.output).toContain('place_follows: program）をやめる')
    resetToRemote()
  })

  it('state names (state_labels) are display only: a new type with them, renamed and dropped, is accepted from an owner and answered with the types', async () => {
    resetToRemote()
    const ROUND = (version: number, labels: string | null) => `---
label: クロチャレの回
version: ${version}
storage: server
states: [planning, open, held, cancelled]
${labels ? `state_labels: ${labels}\n` : ''}final: [held, cancelled]
---
`
    write('.acb/types/round.md', ROUND(1, '{ planning: 準備中, open: 受付中, held: 開催済み }'))
    commit('a new type with state names')
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    const roundOf = async () => ((await api('u-member', 'GET', '/types')).body.data?.types as Array<{ definition: { name: string; states: string[]; stateLabels?: Record<string, string> } }>)
      .find(t => t.definition.name === 'round')?.definition
    expect(await roundOf()).toMatchObject({ states: ['planning', 'open', 'held', 'cancelled'], stateLabels: { planning: '準備中', open: '受付中', held: '開催済み' } })

    write('.acb/types/round.md', ROUND(2, '{ planning: 支度中, cancelled: やめた回 }'))
    commit('rename and add state names')
    expect(pushAs('owner').ok).toBe(true)
    write('.acb/types/round.md', ROUND(3, null))
    commit('drop the state names')
    const dropped = pushAs('admin')
    expect(dropped.output).not.toContain('消す・名前を変える変更はまだできません')
    expect(dropped.ok).toBe(true)
    await services.records.refreshIndex(owner)
    const now = await roundOf()
    expect(now?.states).toEqual(['planning', 'open', 'held', 'cancelled'])
    expect(now && 'stateLabels' in now).toBe(false)
    expect(((await api('u-owner', 'GET', '/problems')).body.data?.problems as Array<{ path: string }>).filter(p => p.path === '.acb/types/round.md')).toEqual([])
    resetToRemote()
  })

  it('a task through the engine: attached version checked against the repository; a file type’s milestone line committed through the push checker', async () => {
    const created = await api('u-owner', 'POST', '/item', { type: 'task', title: '提案書の見直し', fields: { assignee: 'u-member' }, links: { files: ['営業部/商談/提案書.md'] } })
    expect(created.status).toBe(201)
    const id = (created.body.data?.record as { id: string }).id
    expect(created.body.data?.record).toMatchObject({ path: null })
    const tip = git(['-C', bare, 'rev-parse', 'main']).trim()

    // Asked of someone in no common department: 引き受け待ち until they accept (records.md "Acceptance").
    expect(created.body.data?.record).toMatchObject({ state: 'awaiting_acceptance' })
    expect((await api('u-member', 'POST', `/item/${id}/actions/accept`, { expectedVersion: 1 })).status).toBe(200)
    expect((await api('u-member', 'POST', `/item/${id}/actions/start`, { expectedVersion: 2 })).status).toBe(200)
    const notPushed = await api('u-member', 'POST', `/item/${id}/actions/request_review`, {
      expectedVersion: 3, args: { reviewer: 'u-owner' }, attachments: [{ link: 'files', path: '営業部/商談/提案書.md', commit: 'f'.repeat(40) }],
    })
    expect(notPushed).toMatchObject({ status: 409, body: { code: 'ATTACHMENT_NOT_SYNCED' } })
    const review = await api('u-member', 'POST', `/item/${id}/actions/request_review`, {
      expectedVersion: 3, args: { reviewer: 'u-owner' }, attachments: [{ link: 'files', path: '営業部/商談/提案書.md', commit: tip }],
    })
    expect(review.status).toBe(200)
    expect((await api('u-owner', 'GET', '/my-turn')).body.data?.records).toEqual([expect.objectContaining({ id, state: 'review' })])
    expect((await api('u-owner', 'POST', `/item/${id}/actions/complete`, { expectedVersion: 4, note: '問題なし' })).status).toBe(200)
    expect(git(['-C', bare, 'rev-parse', 'main']).trim()).toBe(tip) // a server record: nothing committed
    const history = await api('u-member', 'GET', `/item/${id}/history`)
    expect((history.body.data?.entries as Array<{ action: string }>).map(e => e.action)).toEqual(['create', 'accept', 'start', 'request_review', 'complete'])
    expect((await api('u-member', 'GET', `/item/${id}/versions/3`)).body.data).toMatchObject({ version: 3, state: 'in_progress' })

    // A company's own file-backed type: its milestone line is the server's own commit.
    resetToRemote()
    write('.acb/types/memo.md', '---\nlabel: メモ\nversion: 1\nstorage: file\nstates: [open, closed]\nactions:\n  close: { label: 閉じる, from: [open], to: closed, who: [anyone], note: required, history_line: true }\n---\n')
    write('営業部/メモ/見直し.md', record('memo-memo0001', 'memo', '見直しのメモ'))
    commit('memo type and file')
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    expect((await api('u-member', 'POST', '/item/memo-memo0001/actions/close', { expectedVersion: 0, note: '問題なし' })).status).toBe(200)
    let text = ''
    for (let i = 0; i < 200 && !text.includes('## 経緯'); i++) {
      try { text = git(['-C', bare, 'show', 'main:営業部/メモ/見直し.md']) } catch { text = '' }
      if (!text.includes('## 経緯')) await new Promise(r => setTimeout(r, 100))
    }
    expect(text).toMatch(/## 経緯\n\n- \d{4}-\d{2}-\d{2} 閉じる（u-member）：問題なし\n/)
    expect(git(['-C', bare, 'log', '-1', '--format=%an'])).toContain('AI Company Builder')
  })

  it('見てもらった後に全社フォルダのファイルが変わったら、OK は止まる（差し戻しはでき、もう一度見てもらえば新しい版に OK できる）', async () => {
    // The server's own commits (a milestone line) are not in the clone yet.
    git(['fetch', '-q', bare, 'main'], clone)
    git(['reset', '-q', '--hard', 'FETCH_HEAD'], clone)
    const created = await api('u-owner', 'POST', '/item', { type: 'task', title: 'メモの見直し', fields: { assignee: 'u-member' }, links: { files: ['営業部/メモ.md'] } })
    const id = (created.body.data?.record as { id: string }).id
    expect((await api('u-member', 'POST', `/item/${id}/actions/accept`, { expectedVersion: 1 })).status).toBe(200)
    const handAt = async (expectedVersion: number) => {
      const tip = git(['-C', bare, 'rev-parse', 'main']).trim()
      const r = await api('u-member', 'POST', `/item/${id}/actions/request_review`, {
        expectedVersion, args: { reviewer: 'u-owner' }, attachments: [{ link: 'files', path: '営業部/メモ.md', commit: tip }],
      })
      expect(r.status).toBe(200)
      return { tip, blob: git(['-C', bare, 'rev-parse', `${tip}:営業部/メモ.md`]).trim(), entry: (r.body.data as { entry: { attachments: unknown[] } }).entry }
    }
    const first = await handAt(2)
    // The blob is kept beside the commit (git's own id of the file's content).
    expect(first.entry.attachments).toEqual([{ link: 'files', path: '営業部/メモ.md', commit: first.tip, blob: first.blob }])

    write('営業部/メモ.md', '# ただのメモ\n\n見てもらった後に書き足した。\n')
    commit('edit after the review was asked')
    expect(pushAs('owner').ok).toBe(true)
    // pushAs blocks this process; let the API's idle connection close before the next request (no stale socket).
    await new Promise(r => setTimeout(r, 100))
    const stopped = await api('u-owner', 'POST', `/item/${id}/actions/complete`, { expectedVersion: 3, note: '問題なし' })
    expect(stopped).toMatchObject({ status: 409, body: { code: 'REVIEWED_FILE_CHANGED' } })
    expect((await api('u-owner', 'POST', `/item/${id}/actions/send_back`, { expectedVersion: 3, note: '新しい版で見せてください' })).status).toBe(200)

    const again = await handAt(4)
    const done = await api('u-owner', 'POST', `/item/${id}/actions/complete`, { expectedVersion: 5, note: '問題なし' })
    expect(done.status).toBe(200)
    // The OK's own entry says which version it was for.
    expect((done.body.data as { entry: { attachments: unknown[] } }).entry.attachments).toEqual([{ link: 'files', path: '営業部/メモ.md', commit: again.tip, blob: again.blob }])
    expect(again.blob).not.toBe(first.blob)
  })

  it('a decision: a server record, nothing committed; the same key records once; a decision file stays an ordinary file', async () => {
    const { db } = await import('../../src/db')
    const now = new Date().toISOString()
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('dep-sales', CO, '営業部', '営業部', now, now)
    const before = git(['-C', bare, 'rev-parse', 'main']).trim()
    const made = await api('u-member', 'POST', '/decisions', {
      folder: '営業部', title: 'A社に窓口を3つ出す', why: 'チャット窓口も最初から入れたいとの要望', source: '商談のメモ', key: 'k-1',
    })
    expect(made.status).toBe(201)
    const id = (made.body.data?.record as { id: string }).id
    expect(git(['-C', bare, 'rev-parse', 'main']).trim()).toBe(before)
    const detail = await api('u-owner', 'GET', `/item/${id}`)
    expect(detail.body.data?.record).toMatchObject({ id, path: null, state: 'unconfirmed', version: 1, fields: { recorded_by: 'human', decided_by: null, owner: 'u-member', why: 'チャット窓口も最初から入れたいとの要望' } })
    // Again with the same key: nothing new.
    const again = await api('u-member', 'POST', '/decisions', { folder: '営業部', title: '対象の窓口を3つにする', why: '同じ', source: '同じ', key: 'k-1' })
    expect(again).toMatchObject({ status: 200, body: { data: { created: false, record: { id } } } })

    // A decision file pushed by a member (as an older build wrote): reported, not a record.
    git(['fetch', '-q', bare, 'main'], clone) // the server's own history-line commit
    resetToRemote()
    write('営業部/意思決定/decision-old00001.md', record('decision-old00001', 'decision', '古い決めたこと'))
    commit('an old decision file')
    expect(pushAs('member').ok).toBe(true)
    await services.records.refreshIndex(owner)
    expect((await api('u-owner', 'GET', '/item/decision-old00001')).status).toBe(404)
    const problems = await api('u-owner', 'GET', '/problems')
    expect(problems.body.data?.problems).toContainEqual(expect.objectContaining({ path: '営業部/意思決定/decision-old00001.md', kind: 'server_only_type' }))
  })

  it('例外（この件だけ）: set at creation, changed by who may confirm, and said in words wherever the record is read', async () => {
    const made = await api('u-member', 'POST', '/decisions', {
      folder: '営業部', title: '今回の見積は特別に20%値引きしてよい', why: '初回の大口のため', source: '商談のメモ', exception: true,
    })
    expect(made.status).toBe(201)
    const id = (made.body.data?.record as { id: string }).id
    // What the AI reads (records_get / records_query answer the same summaries) carries the mark in words.
    const read = await api('u-owner', 'GET', `/item/${id}`)
    expect(read.body.data?.record).toMatchObject({ fields: { exception: true }, exceptionNotice: expect.stringContaining('前例にしない') })
    const listed = await api('u-owner', 'POST', '/query', { type: 'decision' })
    expect(listed.body.data?.records).toContainEqual(expect.objectContaining({ id, exceptionNotice: expect.stringContaining('例外（この件だけ）') }))
    // The member who recorded it is its 確かめる人: they may clear the mark; the notice goes with it.
    const cleared = await api('u-member', 'POST', `/item/${id}/actions/set_exception`, { expectedVersion: 1, args: { exception: false } })
    expect(cleared.status).toBe(200)
    const after = (await api('u-owner', 'GET', `/item/${id}`)).body.data?.record as Record<string, unknown>
    expect(after).toMatchObject({ version: 2, fields: { exception: false } })
    expect(after.exceptionNotice).toBeUndefined()
  })

  it('a type a migration retired takes no new definition from a push (retired_type), even an additive one; a rollback opens it', async () => {
    resetToRemote()
    const COHORT = (version: number, extra = '') => `---\nlabel: 期\nversion: ${version}\nstorage: server\nfields:\n  starts_on: { label: 開始日, kind: date, source: server }\n${extra}states: [open, closed]\n---\n`
    write('.acb/types/cohort.md', COHORT(1))
    commit('a cohort type')
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    const { db } = await import('../../src/db')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const book = sqliteCompanyData(db).forCompany(CO).recordMigrations
    const at = new Date().toISOString()
    expect(book.startRun({ id: 'mig.cohort', oldType: 'cohort', newTypes: ['cohort_v2'], state: 'switching', packageFingerprint: 'sha256:x', oldIds: [], approvedBy: 'u-owner', approvedAt: at, startedAt: at, updatedAt: at })).toBe(true)
    book.setRunState('mig.cohort', 'switching', 'done', at)
    write('.acb/types/cohort.md', COHORT(2, '  memo: { label: メモ, kind: text, source: server }\n'))
    commit('add a field to the retired type')
    // The push checker does not know the runs: the push lands, the index refuses it.
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    const versionsOf = async () => ((await api('u-owner', 'GET', '/types')).body.data?.types as Array<{ definition: { name: string }; versions: number[] }>)
      .find(t => t.definition.name === 'cohort')?.versions
    expect(await versionsOf()).toEqual([1])
    expect((await api('u-owner', 'GET', '/problems')).body.data?.problems).toContainEqual(expect.objectContaining({ path: '.acb/types/cohort.md', kind: 'retired_type' }))
    book.setRunState('mig.cohort', 'done', 'rolled_back', new Date().toISOString())
    write('.acb/types/cohort.md', COHORT(3, '  memo: { label: メモ, kind: text, source: server }\n'))
    commit('again after the rollback')
    expect(pushAs('owner').ok).toBe(true)
    await services.records.refreshIndex(owner)
    expect(await versionsOf()).toEqual([1, 3])
    resetToRemote()
  })
})
