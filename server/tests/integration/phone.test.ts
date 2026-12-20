/**
 * Integration Test: the phone page (routes/phone.ts) and its one door to the 任せた仕事 operations (services/works/phone-door.ts,
 * operations/). The page is the member's own session only; the door runs only listed operations open to the phone, each a
 * read or a declared action of the work — never an approval or a send; an approval stays the member's own press on the
 * approval card through the app's own session route.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { PHONE_CSP, phoneOpsRoute, phonePageRoute } from '../../src/routes/phone'
import { WORK_OPERATIONS } from '../../src/services/works/operations'
import { OPERATION_KINDS } from '../../src/services/works/operations/operation'
import { titleOfWords } from '../../src/services/works/operations/works-request'
import { createPhoneDoor } from '../../src/services/works'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ph-co'
const TS = '2026-12-20T00:00:00.000Z'
const app = new Hono().route('/m', phonePageRoute).route('/api/companies/:companyId', phoneOpsRoute)
const opCall = (name: string, body: unknown) => app.request(`/api/companies/${CO}/phone/ops/${encodeURIComponent(name)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const OPS_DIR = join(__dirname, '../../src/services/works/operations')
const PAGE_JS = readFileSync(join(__dirname, '../../src/phone/phone.js'), 'utf8')

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const [user, role] of [['u-owner', 'owner'], ['u-alice', 'member'], ['u-bob', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, TS, TS)
  }
})

describe('スマホのページは、本人のセッションだけで開く', () => {
  it('ログインしていないブラウザはログインの画面へ送り、それ以外は 401。どのファイル名でも同じ答え', async () => {
    currentUser.id = null
    for (const path of ['/m/', '/m/phone.js', '/m/nothing']) {
      const page = await app.request(path, { headers: { Accept: 'text/html' } })
      expect(page.status, path).toBe(302)
      expect(page.headers.get('Location')).toBe('/login?redirect=%2Fm%2F')
      expect((await app.request(path)).status, path).toBe(401)
    }
  })

  it('ログインしていれば3つのファイルだけを、自分の物しか読まない決まり（CSP）つきで返す', async () => {
    currentUser.id = 'u-alice'
    const page = await app.request('/m/')
    expect(page.status).toBe(200)
    expect(page.headers.get('Content-Security-Policy')).toBe(PHONE_CSP)
    expect(page.headers.get('X-Frame-Options')).toBe('DENY')
    expect(page.headers.get('Cache-Control')).toBe('no-store')
    expect(await page.text()).toContain('任せた仕事')
    expect((await app.request('/m/phone.js')).headers.get('Content-Type')).toContain('javascript')
    for (const path of ['/m/index.ts', '/m/../routes/phone.ts', '/m/phone.js.map', '/m/%2e%2e/app.ts']) expect((await app.request(path)).status, path).toBe(404)
  })
})

describe('スマホの口は、一覧にある操作だけを、本人として動かす（承認や送信の操作は無い）', () => {
  it('操作は1つ1ファイルで、一覧とフォルダが合う', () => {
    const files = readdirSync(OPS_DIR).filter(f => f.endsWith('.ts') && f !== 'index.ts' && f !== 'operation.ts').sort()
    expect(files).toEqual(['works-confirm.ts', 'works-drop.ts', 'works-list.ts', 'works-request.ts', 'works-stop.ts'])
    expect(WORK_OPERATIONS.map(op => op.name).sort()).toEqual(['works.confirm', 'works.drop', 'works.list', 'works.request', 'works.stop'])
  })

  it('どの操作も「読む」か「仕事の決まった動き」だけで、承認する・送る操作は1つも無い', () => {
    for (const op of WORK_OPERATIONS) {
      expect(OPERATION_KINDS, op.name).toContain(op.kind)
      expect(op.kind, op.name).not.toBe('approval-request')
      expect(op.name, op.name).not.toMatch(/approve|send|approval/i)
      expect(op.surfaces, op.name).toEqual(['phone'])
    }
  })

  it('ログインしていなければ 401、メンバーでなければ 404（AI の通行証はセッションではない）', async () => {
    currentUser.id = null
    expect((await opCall('works.list', {})).status).toBe(401)
    currentUser.id = 'u-stranger'
    expect((await opCall('works.list', {})).status).toBe(404)
  })

  it('一覧に無い操作・承認を名乗る操作・形の違う入力は、同じ1つの答えで断る', async () => {
    currentUser.id = 'u-alice'
    for (const [name, body] of [['approvals.approve', {}], ['works.delete', {}], ['works.list', { view: 'everyone' }], ['works.request', { words: 'x' }]] as const) {
      const r = await opCall(name, body)
      expect(r.status, name).toBe(400)
      expect(((await r.json()) as Json).code, name).toBe('PHONE_OPERATION_REFUSED')
    }
  })

  it('スマホに開いていない操作は、一覧にあっても動かさない', async () => {
    let ran = false
    const mcpOnly = { name: 'works.mcpOnly', kind: 'read' as const, surfaces: ['mcp' as const], input: () => ({}), run: () => { ran = true; return { ok: true as const, value: null } } }
    const door = createPhoneDoor({ works: {} as never, log: { info: () => {}, warn: () => {} } as never, operations: [mcpOnly] })
    expect(door.names()).toEqual([])
    expect(await door.call({ companyId: CO, userId: 'u-alice', role: 'member' }, 'works.mcpOnly', {})).toMatchObject({ ok: false, body: { code: 'PHONE_OPERATION_REFUSED' } })
    expect(ran).toBe(false)
  })

  it('スマホの頼みは下書きになり、本人が［任せる］を押して初めて任せる。同じ送信をもう一度しても下書きは1つ', async () => {
    currentUser.id = 'u-alice'
    const body = { words: '競合30社の料金を調べて\n比較表にしてください', doneWhen: '30社の比較表がある', due: '2026-12-25', place: 'auto', ref: 'r1' }
    const made = ((await (await opCall('works.request', body)).json()) as Json).data
    expect(made).toMatchObject({ state: 'draft', source: 'phone', title: '競合30社の料金を調べて', conversationId: null, inputs: [] })
    expect(((await (await opCall('works.request', body)).json()) as Json).data.id).toBe(made.id)
    // Bob never sees it; alice hands it over at the version shown, then stops it.
    currentUser.id = 'u-bob'
    expect((((await (await opCall('works.list', {})).json()) as Json).data.works as Json[]).some(w => w.id === made.id)).toBe(false)
    expect(((await (await opCall('works.stop', { workId: made.id })).json()) as Json).code).toBe('WORK_NOT_FOUND')
    currentUser.id = 'u-alice'
    const handed = ((await (await opCall('works.confirm', { workId: made.id, version: made.version })).json()) as Json).data
    expect(handed.state).toBe('waiting')
    const stopped = ((await (await opCall('works.stop', { workId: made.id })).json()) as Json).data
    expect(stopped.line).toBe('止めました。この仕事は、もう動きません。')
  })

  it('長い1行目は、題として80字に切る（言葉そのものは目的に残る）', () => {
    expect(titleOfWords('あ'.repeat(100))).toHaveLength(80)
    expect(titleOfWords('  一行目 \n二行目')).toBe('一行目')
  })
})

describe('承認は、本人がスマホのページで押す人の操作で、アプリと同じセッションの道を通る', () => {
  it('ページは承認をカードの固定の中身（hash）と理由つきで、承認の道へ本人のセッションで送る。ほかの道や通行証は使わない', () => {
    expect(PAGE_JS).toContain("'/approvals/' + encodeURIComponent(a.id) + '/approve'")
    expect(PAGE_JS).toContain('hash: card.data.hash, reason: reason.value')
    expect(PAGE_JS).toContain("credentials: 'same-origin'")
    expect(PAGE_JS).not.toMatch(/Authorization|acb_rec_|records-ai|Bearer/)
    // The work's words and the server's refusals are drawn as text, never as HTML.
    expect(PAGE_JS).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/)
  })
})
