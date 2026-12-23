/**
 * Integration Test: the phone page (routes/phone.ts) and its entrance to the business operations' one door (services/operations/door.ts `phone`,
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

import '../helpers/cloud-works-on'
import { sqliteMemberRunners } from '../../src/adapters/sqlite/member-runners'
import { readFileSync } from 'fs'
import { join } from 'path'
import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { PHONE_CSP, phoneOpsRoute, phonePageRoute } from '../../src/routes/phone'
import { OPERATIONS } from '../../src/services/operations/registry'
import { createOperationsDoor } from '../../src/services/operations/door'
import { titleOfWords, workStart } from '../../../shared/core/works'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ph-co'
const TS = '2026-12-20T00:00:00.000Z'
const app = new Hono().route('/m', phonePageRoute).route('/api/companies/:companyId', phoneOpsRoute)
const opCall = (name: string, body: unknown) => app.request(`/api/companies/${CO}/phone/ops/${encodeURIComponent(name)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const PAGE_JS = readFileSync(join(__dirname, '../../src/phone/phone.js'), 'utf8')

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const [user, role] of [['u-owner', 'owner'], ['u-alice', 'member'], ['u-bob', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, TS, TS)
    // Each connected their runner once; it does not answer here (helpers/cloud-works-on.ts).
    sqliteMemberRunners(db).numberFor(CO, user, `m-runner-${user}`, TS)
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
    expect((await app.request('/m')).status).toBe(200)
    for (const path of ['/m/constructor', '/m/__proto__', '/m/index.ts', '/m/../routes/phone.ts', '/m/phone.js.map', '/m/%2e%2e/app.ts']) expect((await app.request(path)).status, path).toBe(404)
  })
})

describe('スマホの口は、一覧にある操作だけを、本人として動かす（承認や送信の操作は無い）', () => {
  it('スマホに開いている操作は 任せた仕事の「読む」と「決まった動き」だけで、承認する・送る・承認を頼む操作は1つも無い', () => {
    const phone = OPERATIONS.filter(o => (o.surfaces as readonly string[]).includes('phone'))
    expect(phone.map(o => o.name).sort()).toEqual(['works.confirm', 'works.continue', 'works.drop', 'works.list', 'works.request', 'works.stop'])
    for (const op of phone) {
      expect(['read', 'declared-action'], op.name).toContain(op.kind)
      expect(op.name, op.name).not.toMatch(/approve|send|approval/i)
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
      expect(r.status, name).toBe(403)
      expect(((await r.json()) as Json).code, name).toBe('PLUGIN_BRIDGE_REFUSED')
    }
  })

  it('スマホの口は、橋の操作（記録の読み書き・承認のお願い）を名乗られても動かさず、何も読まない', async () => {
    const touched: string[] = []
    const deps = new Proxy({}, { get: (_, k) => { touched.push(String(k)); return () => { throw new Error(`asked ${String(k)}`) } } })
    const door = createOperationsDoor(deps as Parameters<typeof createOperationsDoor>[0])
    const alice = { companyId: CO, userId: 'u-alice', role: 'member' as const }
    for (const op of ['records.get', 'records.act', 'approvals.request', 'records.query']) {
      expect(await door.phone(alice, { op, args: { recordId: 'r', type: 'task', action: 'x', operation: 'y', input: {} } }), op).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    }
    expect(touched).toEqual([])
  })

  it('スマホの頼みは下書きになり、本人が［任せる］を押して初めて任せる。同じ送信をもう一度しても下書きは1つ', async () => {
    currentUser.id = 'u-alice'
    const body = { words: '競合30社の料金を調べて\n比較表にしてください', doneWhen: '30社の比較表がある', due: '2026-12-25', place: 'cloud', ref: 'r1' }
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

/** A very small stand-in for the browser's DOM: enough for phone.js to draw and be pressed (no HTML is ever parsed). */
class FakeEl {
  children: FakeEl[] = []
  parent: FakeEl | null = null
  textContent = ''
  className = ''
  hidden = false
  disabled = false
  value = ''
  type = ''
  rows = 0
  maxLength = 0
  placeholder = ''
  attrs: Record<string, string> = {}
  listeners: Record<string, Array<(e: unknown) => unknown>> = {}
  constructor(public tag: string, public id = '') {}
  get childElementCount() { return this.children.length }
  get lastChild() { return this.children[this.children.length - 1] ?? null }
  append(...xs: Array<FakeEl | string>) { for (const x of xs) { const c = typeof x === 'string' ? Object.assign(new FakeEl('#text'), { textContent: x }) : x; c.parent = this; this.children.push(c) } }
  replaceChildren(...xs: FakeEl[]) { this.children = []; this.append(...xs) }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this) }
  after(x: FakeEl) { const p = this.parent!; x.remove(); p.children.splice(p.children.indexOf(this) + 1, 0, x); x.parent = p }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  addEventListener(k: string, f: (e: unknown) => unknown) { (this.listeners[k] ??= []).push(f) }
  querySelector() { return null }
  reset() {}
  text(): string { return this.textContent + this.children.map(c => c.text()).join('') }
  all(): FakeEl[] { return [this, ...this.children.flatMap(c => c.all())] }
  async click() { for (const f of this.listeners.click ?? []) await f({}) }
}

async function runPage(answers: (path: string, body: Json) => Json, start: Json = { places: ['cloud'], reason: null, text: '', work: null }) {
  const ids: Record<string, FakeEl> = {}
  for (const id of ['notice', 'company', 'ask', 'reload', 'works', 'checks', 'approvals', 'words', 'done-when', 'due', 'ask-start', 'ask-submit', 'ask-section', 'checks-section', 'approvals-section']) ids[id] = new FakeEl('x', id)
  // The page's order (index.html): the notice, the form to ask for work, the works, the checks, the requests to approve.
  const main = new FakeEl('main')
  main.append(ids.notice, ids['ask-section'], ids['checks-section'], ids['approvals-section'])
  const calls: Array<{ path: string; method: string; body: Json; credentials: string; headers: Record<string, string> }> = []
  const document = { getElementById: (id: string) => ids[id], createElement: (t: string) => new FakeEl(t), createTextNode: (t: string) => Object.assign(new FakeEl('#text'), { textContent: t }) }
  const window = {
    crypto: { getRandomValues: (a: Uint8Array) => a },
    location: { href: '' },
    confirm: () => true,
    fetch: async (path: string, init: { method?: string; body?: string; credentials: string; headers?: Record<string, string> }) => {
      const body = init.body ? JSON.parse(init.body) : null
      calls.push({ path, method: init.method ?? 'GET', body, credentials: init.credentials, headers: init.headers ?? {} })
      const answer = answers(path, body)
      // An answer `{ refused: {...} }` is the server's refusal body.
      if (answer && typeof answer === 'object' && 'refused' in answer) return { status: 409, ok: false, json: async () => ({ success: false, ...answer.refused }) }
      return { status: 200, ok: true, json: async () => ({ success: true, data: answers(path, body) ?? (path.endsWith('/me/work-start') ? start : null) }) }
    },
  }
  new Function('document', 'window', PAGE_JS)(document, window)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise(r => setTimeout(r, 10))
  return { ids, calls, main }
}

describe('スマホのページは、サーバーが今始められると言った場所だけを出す', () => {
  const page = (start: Json, works: Json[] = []) => runPage(path => {
    if (path === '/api/companies') return [{ id: CO, name: 'テスト' }]
    if (path.endsWith('/me/work-start')) return start
    if (path.endsWith('/phone/ops/works.list')) return { works }
    if (path.endsWith('/phone/ops/works.confirm')) return { line: '始まるのを待っています。' }
    return { approvals: [] }
  })
  const facts = { kind: 'company' as const, offered: true, connected: true, stopped: false }

  it('始められるときは場所を言い、その場所で送る。始められないときは、書く前に理由を言い、押せない', async () => {
    const yes = await page({ ...workStart(facts), work: null })
    expect(yes.ids['ask-start'].textContent).toContain('クラウド')
    expect(yes.ids['ask-submit'].disabled).toBe(false)
    await yes.ids.ask.listeners.submit[0]({ preventDefault() {}, currentTarget: yes.ids.ask })
    expect(yes.calls.find(c => c.path.endsWith('/works.request'))!.body.place).toBe('cloud')
    const no = await page({ ...workStart({ ...facts, connected: false }), work: null })
    expect(no.ids['ask-start'].textContent).toContain('つながっていません')
    expect(no.ids['ask-submit'].disabled).toBe(true)
    await no.ids.ask.listeners.submit[0]({ preventDefault() {}, currentTarget: no.ids.ask })
    expect(no.calls.some(c => c.path.endsWith('/works.request'))).toBe(false)
  })

  it('ページの作りにも「PCで始まる」場所は書かれていない', () => {
    const html = readFileSync(join(__dirname, '../../src/phone/index.html'), 'utf8')
    expect(html).not.toMatch(/このPC|name="place"/)
  })

  it('「このPCのみ」で待っている仕事には［クラウドで始める］が出て、押した時だけ場所を変える', async () => {
    const kept = { id: 'wk_1', version: 4, title: '前の仕事', state: 'waiting', line: 'まだ始まっていません。', place: 'pc', can: { confirm: false, drop: false, stop: true, toCloud: true } }
    const { ids, calls } = await page({ ...workStart(facts), work: null }, [kept])
    expect(calls.some(c => c.path.endsWith('/works.confirm'))).toBe(false)
    await ids.works.children[0].all().find(e => e.tag === 'button' && e.textContent === 'クラウドで始める')!.click()
    expect(calls.find(c => c.path.endsWith('/works.confirm'))!.body).toEqual({ workId: 'wk_1', version: 4, place: 'cloud' })
  })
})

describe('承認は、本人がスマホのページで押す人の操作で、アプリと同じセッションの道を通る', () => {
  const APPROVAL = { id: 'ap-1', state: 'pending', viewerMayApprove: true, similar: null, hash: 'sha256:abc', changes: [{ label: '金額', beforeShown: '120万円', afterShown: '150万円' }], create: null }
  const answers = (path: string): Json => {
    if (path === '/api/companies') return [{ id: CO, name: 'テスト' }]
    if (path.endsWith('/phone/ops/works.list')) return { works: [] }
    if (path.endsWith('/approvals?scope=to-me&state=pending')) return { approvals: [{ id: 'ap-1', operationLabel: '案件の欄を書き換える', recordTitle: 'A社', summary: '金額 120万円 → 150万円', viewerMayApprove: true }] }
    if (path.endsWith('/approvals/ap-1')) return { approval: APPROVAL }
    if (path.endsWith('/approvals/ap-1/approve')) return { approval: { ...APPROVAL, state: 'approved' } }
    return null
  }

  it('中身（変わる前と後）を見せてから、その中身の hash と理由をつけて、本人のセッションで承認の道へ送る', async () => {
    const { ids, calls } = await runPage(answers)
    const card = ids.approvals.children[0]
    const open = card.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!
    await open.click()
    expect(card.text()).toContain('金額：120万円 → 150万円')
    card.all().find(e => e.tag === 'textarea')!.value = '予算の範囲内のため'
    await card.all().find(e => e.tag === 'button' && e.textContent === '承認する')!.click()
    const approve = calls.find(c => c.path.endsWith('/approve'))!
    expect(approve).toMatchObject({ path: `/api/companies/${CO}/approvals/ap-1/approve`, method: 'POST', credentials: 'same-origin', body: { hash: 'sha256:abc', reason: '予算の範囲内のため' } })
    expect(ids.notice.textContent).toBe('承認しました。')
    // No OK asked: the press says nothing of reasons shown.
    expect(approve.headers['X-ACB-Approval-Kinds']).toBeUndefined()
    // Nothing else the page calls approves or names a token: only the session's own routes.
    expect(calls.every(c => c.credentials === 'same-origin')).toBe(true)
    expect(calls.filter(c => /approve|send-back/.test(c.path))).toHaveLength(1)
  })

  it('開いた時にもう決まっていた・似た記録があるお願いは、スマホでは承認を押せない（PCのアプリで確かめる）', async () => {
    for (const now of [{ ...APPROVAL, state: 'approved' }, { ...APPROVAL, similar: { items: [{ id: 'x' }], typeLabel: '案件', outside: 'checked' } }]) {
      const { ids, calls } = await runPage(path => (path.endsWith('/approvals/ap-1') ? { approval: now } : answers(path)))
      const card = ids.approvals.children[0]
      await card.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
      expect(card.all().some(e => e.tag === 'button' && e.textContent === '承認する'), now.state).toBe(false)
      expect(calls.some(c => c.path.endsWith('/approve'))).toBe(false)
    }
  })

  it('対象の記録を読めないお願いは、空のカードにせず、わけと差し戻せることを言う（記録が消えた時はそう言う）', async () => {
    for (const [gone, why] of [[{}, '対象の記録を今は読めないため、中身を出していません。'], [{ recordGone: true }, '対象の記録が消されたため、中身を出していません。']] as const) {
      const hidden = { ...APPROVAL, changes: [], contentHidden: true, ...gone }
      const { ids } = await runPage(path => (path.endsWith('/approvals/ap-1') ? { approval: hidden } : answers(path)))
      const card = ids.approvals.children[0]
      await card.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
      expect(card.text()).toContain(`${why}差し戻しはできます。`)
      expect(card.all().some(e => e.tag === 'button' && e.textContent === '差し戻す')).toBe(true)
    }
  })

  /** An OK request's card (`okRequest`), as the server answers it to an approver who reads the record. */
  const OK_CARD = {
    ...APPROVAL, okRequest: { says: ['金額の変更には責任者の OK が要ります'] },
    glance: { reasons: ['金額の変更には責任者の OK が要ります'], rulesChanged: false, steady: [{ field: 'stage', label: '段階', shown: '提案' }] },
  }
  const openOk = async (card: Json) => {
    const page = await runPage(path => (path.endsWith('/approvals/ap-1') ? { approval: card } : answers(path)))
    const li = page.ids.approvals.children[0]
    await li.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
    return { ...page, li, approveButton: () => li.all().find(e => e.tag === 'button' && e.textContent === '承認する') }
  }

  it('OK が要るお願いは、アプリのカードと同じ理由（決まりの言葉）と変わる前後をボタンの上に出し、出した時だけ「理由を見せた」と言って承認する', async () => {
    const { li, calls, approveButton, ids } = await openOk(OK_CARD)
    const text = li.text()
    expect(text).toContain('金額：120万円 → 150万円')
    expect(text).toContain('段階：提案（変わりません）')
    expect(text).toContain('OK が要る理由金額の変更には責任者の OK が要ります')
    // The reasons come before the button.
    const all = li.all()
    expect(all.findIndex(e => e.textContent === '金額の変更には責任者の OK が要ります')).toBeLessThan(all.indexOf(approveButton()!))
    li.all().find(e => e.tag === 'textarea')!.value = '予算の範囲内のため'
    await approveButton()!.click()
    const approve = calls.find(c => c.path.endsWith('/approve'))!
    expect(approve).toMatchObject({ body: { hash: 'sha256:abc', reason: '予算の範囲内のため' }, headers: { 'X-ACB-Approval-Kinds': 'ok-reasons' } })
    expect(ids.notice.textContent).toBe('承認しました。')
  })

  it('OK が要るのに理由を出せないお願い（記録を読めない・理由が空）や、決まりが書き換わったお願いには［承認する］を出さず、どこで決めるかを1行で言う（差し戻しはできる）', async () => {
    const cases: Array<[Json, string]> = [
      [{ ...OK_CARD, changes: [], contentHidden: true, okRequest: { says: [] }, glance: { reasons: [], rulesChanged: false, steady: [] } }, '対象の記録を今は読めないため、中身を出していません。差し戻しはできます。'],
      [{ ...OK_CARD, okRequest: { says: [] }, glance: null }, 'OK が要る理由をここに出せないため、スマホでは承認できません。PC の ACB アプリで確かめてください。'],
      [{ ...OK_CARD, okRequest: { says: [] }, glance: { reasons: [], rulesChanged: true, steady: [] } }, 'お願いの後で決まりが書き換わりました。このお願いはもう承認できません。お願いした人に、もう一度お願いしてもらってください。'],
    ]
    for (const [card, line] of cases) {
      const { li, calls, approveButton } = await openOk(card)
      expect(approveButton()).toBeUndefined()
      expect(li.text()).toContain(line)
      expect(li.text()).not.toContain('OK が要る理由金額')
      expect(li.all().some(e => e.tag === 'button' && e.textContent === '差し戻す')).toBe(true)
      expect(calls.some(c => c.path.endsWith('/approve'))).toBe(false)
    }
  })

  it('OK の理由を見せていないので、OK が要るお願いは断られ、PC の ACB アプリで承認するよう言う（アプリを新しくする話はしない）', async () => {
    const refused = { refused: { error: 'このお願いは、OK が要る理由を確かめてから押すものです。アプリを新しくしてから承認してください。', code: 'OK_NEEDS_APP' } }
    const { ids } = await runPage(path => (path.endsWith('/approve') ? refused : answers(path)))
    const card = ids.approvals.children[0]
    await card.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
    card.all().find(e => e.tag === 'textarea')!.value = '予算の範囲内のため'
    await card.all().find(e => e.tag === 'button' && e.textContent === '承認する')!.click()
    expect(ids.notice.textContent).toBe('このお願いは、OK が要る理由を確かめてから押すものです。PC の ACB アプリで承認してください。')
  })

  it('理由の欄には、お願いの下書きが最初から入り、直さずに1回押せば承認できる（下書きが無ければ空のまま）', async () => {
    for (const [card, filled, hint] of [
      [{ ...APPROVAL, proposedReason: '予算の範囲内です', requestedByAi: true }, '予算の範囲内です', 'AI の下書きが入っています。直せます'],
      [{ ...APPROVAL, proposedReason: '先方と合意済みです', requestedByAi: false }, '先方と合意済みです', 'お願いした人の下書きが入っています。直せます'],
      [{ ...APPROVAL, proposedReason: null }, '', null],
    ] as const) {
      const { ids, calls } = await runPage(path => (path.endsWith('/approvals/ap-1') ? { approval: card } : answers(path)))
      const li = ids.approvals.children[0]
      await li.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
      expect(li.all().find(e => e.tag === 'textarea')!.value).toBe(filled)
      if (hint) expect(li.text()).toContain(hint)
      else expect(li.text()).not.toContain('下書きが入っています')
      await li.all().find(e => e.tag === 'button' && e.textContent === '承認する')!.click()
      expect(calls.find(c => c.path.endsWith('/approve'))!.body).toEqual({ hash: 'sha256:abc', reason: filled })
    }
  })

  it('承認のお願いがあるときは、頼む欄より上に出る（無いときは今までどおり最後）', async () => {
    const order = (main: FakeEl) => main.children.map(c => c.id)
    const some = await runPage(answers)
    expect(order(some.main)).toEqual(['notice', 'approvals-section', 'ask-section', 'checks-section'])
    const none = await runPage(path => (path.endsWith('/approvals?scope=to-me&state=pending') ? { approvals: [] } : answers(path)))
    expect(order(none.main)).toEqual(['notice', 'ask-section', 'checks-section', 'approvals-section'])
  })

  it('仕事を任せられない会社（サーバーが仕事を受けない）では、頼む欄そのものを出さない。本人が直せる理由のときは理由を言って残す', async () => {
    const off = await runPage(answers, { places: [], reason: 'NOT_OFFERED', text: 'この会社では、まだ仕事を任せられません。', work: null })
    expect(off.ids['ask-section'].hidden).toBe(true)
    const notConnected = await runPage(answers, { places: [], reason: 'NOT_CONNECTED', text: 'つなぎ方を確かめてください。', work: null })
    expect(notConnected.ids['ask-section'].hidden).toBe(false)
    expect(notConnected.ids['ask-start'].textContent).toBe('つなぎ方を確かめてください。')
    const on = await runPage(answers)
    expect(on.ids['ask-section'].hidden).toBe(false)
  })

  it('ページは承認や送信を自分の口の操作として持たず、AI の通行証も HTML も使わない', () => {
    expect(PAGE_JS).not.toMatch(/['"]works\.approv|['"]approvals\.approve/)
    expect(PAGE_JS).not.toMatch(/Authorization|acb_rec_|records-ai|Bearer/)
    expect(PAGE_JS).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/)
  })
})

describe('［続けて頼む］：スマホでは仕事の下の文の欄とボタンだけ（クラウド実行 付録F）', () => {
  const WORK = { id: 'wk_' + 'a'.repeat(32), title: '比較表', line: 'できあがりました。確認を待っています。', state: 'check', place: 'cloud', due: null, version: 4, result: '比較表 v1', turn: 1, turns: [], can: { confirm: false, drop: false, stop: true, followUp: true } }
  const answers = (work: Json) => (path: string): Json => {
    if (path === '/api/companies') return [{ id: CO, name: 'テスト' }]
    if (path.endsWith('/phone/ops/works.list')) return { works: [work] }
    if (path.endsWith('/phone/ops/works.continue')) return { ...work, line: '続けて頼んだ内容で、クラウドが続きを始めるのを待っています。' }
    if (path.endsWith('/approvals?scope=to-me&state=pending')) return { approvals: [] }
    return null
  }

  it('押せる仕事にだけ文の欄が出て、書いた文と見せた版を本人の口の works.continue へ送る', async () => {
    const { ids, calls } = await runPage(answers(WORK))
    const card = ids.works.children[0]
    card.all().find(e => e.tag === 'textarea')!.value = '価格の列も足して'
    await card.all().find(e => e.tag === 'button' && e.textContent === '続けて頼む')!.click()
    expect(calls.find(c => c.path.endsWith('/phone/ops/works.continue'))).toMatchObject({ method: 'POST', credentials: 'same-origin', body: { workId: WORK.id, version: 4, note: '価格の列も足して' } })
    expect(ids.notice.textContent).toBe('続けて頼みました。続けて頼んだ内容で、クラウドが続きを始めるのを待っています。')
    const closed = await runPage(answers({ ...WORK, can: { ...WORK.can, followUp: false } }))
    expect(closed.ids.works.children[0].all().some(e => e.tag === 'textarea' || e.textContent === '続けて頼む')).toBe(false)
  })

  it('書きかけの続きの文は、一覧を読み直しても消えない', async () => {
    const { ids } = await runPage(answers(WORK))
    const box = ids.works.children[0].all().find(e => e.tag === 'textarea')!
    box.value = '書きかけの依頼'
    for (const f of box.listeners.input ?? []) await f({})
    await ids.reload.click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise(r => setTimeout(r, 10))
    expect(ids.works.children[0].all().find(e => e.tag === 'textarea')!.value).toBe('書きかけの依頼')
  })

  it('続きを待つ間は、頼んだことと「前回のできたもの」を出し、できあがったら今のものだけを出す', async () => {
    const turns = [{ turn: 1, request: null, result: '比較表 v1' }, { turn: 2, request: '価格の列も足して', result: null }]
    const waiting = await runPage(answers({ ...WORK, state: 'waiting', result: null, turn: 2, turns, can: { ...WORK.can, followUp: false } }))
    const text = waiting.ids.works.children[0].text()
    expect(text).toContain('続けて頼んだこと：価格の列も足して')
    expect(text).toContain('前回のできたもの：比較表 v1')
    const done = await runPage(answers({ ...WORK, result: '比較表 v2', turn: 2, turns }))
    const doneText = done.ids.works.children[0].text()
    expect(doneText).toContain('できたもの：比較表 v2')
    expect(doneText).not.toContain('前回のできたもの')
  })
})
