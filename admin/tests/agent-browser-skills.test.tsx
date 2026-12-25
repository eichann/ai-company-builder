// 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"): linked from 「ブラウザ操作」; a member or a
// department manager sees nothing and nothing is asked; each Skill shows its domain, write targets in plain words and its
// state; 承認する / 前もって承認 send exactly the version shown; 取り消す asks first; an unusable declaration offers nothing.
// The site is fictional.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import AgentBrowserPage from '@/app/companies/[id]/advanced/ai-safety/browser/page'
import BrowserSkillsPage from '@/app/companies/[id]/advanced/ai-safety/browser/skills/page'
import type { BrowserSkillView, BrowserSkillsView, Capabilities } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/ai-safety/browser/skills`,
  useSearchParams: () => new URLSearchParams(),
}))

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, routes: Record<string, Reply> = {}) {
  const all = { ...companyRoutes(caps), ...routes } as Record<string, Reply>
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    calls.push({ method, url, headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    const reply = all[`${method} ${url}`] ?? { status: 404, body: { error: `no fixture for ${method} ${url}` } }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

const HASH = `sha256:${'a'.repeat(64)}`
const waiting: BrowserSkillView = {
  name: 'order-copy', path: '.claude/skills/order-copy', department: null, declarationHash: HASH, files: 'git:abc', status: 'waiting', problem: null, domain: 'shop.example.test',
  writes: ['/api/orders/register に送る（作る・保存する）：1回まで'], neverRead: ['/api/orders/{n}?copy=1'], afterRead: ['/api/orders/{created}'],
  accountMarker: 'shop-account-id', approval: null,
}
const approved: BrowserSkillView = {
  ...waiting, name: 'order-close', path: '.claude/skills/order-close', status: 'pre_approved',
  approval: { mode: 'pre_approved', how: 'edited', approvedBy: 'u_owner', approvedByName: '山田 花子', approvedAt: '2026-11-25T01:00:00.000Z' },
}
const invalid: BrowserSkillView = {
  ...waiting, name: 'broken', path: '.claude/skills/broken', status: 'invalid', problem: '宣言のドメインが、この会社のブラウザ操作に登録されていません。', domain: null, writes: [], neverRead: [], afterRead: [], accountMarker: null,
}
const list: BrowserSkillsView = { items: [waiting, approved, invalid] }
const routes = { [`GET ${base}/browser-skill-approvals`]: { body: ok(list) } }
const row = async (name: string) => (await screen.findByText(name)).closest('li[data-skill]') as HTMLElement

describe('Skill の承認', () => {
  it('is linked from 「ブラウザ操作」', async () => {
    stubApi(ownerCapabilities, { [`GET ${base}/agent-browser`]: { body: ok({ settings: { mode: 'off', sites: [] }, overrides: [], updatedAt: null, updatedBy: null, history: [] }) } })
    renderInCompany(<AgentBrowserPage />)
    expect(await screen.findByRole('link', { name: /Skill の承認/ })).toHaveAttribute('href', '/companies/co_123/advanced/ai-safety/browser/skills')
  })

  it('a member or a department manager sees nothing and nothing is asked', async () => {
    const calls = stubApi(managerCapabilities)
    renderInCompany(<BrowserSkillsPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(calls.some((c) => /browser-skill/.test(c.url))).toBe(false)
  })

  it('shows each Skill\'s domain, write targets, state and who approved', async () => {
    stubApi(ownerCapabilities, routes)
    renderInCompany(<BrowserSkillsPage />)
    const w = await row('order-copy')
    expect(within(w).getByText('承認待ち')).toBeInTheDocument()
    expect(within(w).getByText('shop.example.test')).toBeInTheDocument()
    expect(within(w).getByText('/api/orders/register に送る（作る・保存する）：1回まで')).toBeInTheDocument()
    expect(within(w).getByText(/読んではいけないアドレス：\/api\/orders\/\{n\}\?copy=1/)).toBeInTheDocument()
    expect(within(w).queryByRole('button', { name: /取り消す/ })).toBeNull()
    const a = await row('order-close')
    expect(within(a).getByText('前もって承認')).toBeInTheDocument()
    expect(within(a).getByText(/宣言を直したので承認：山田 花子/)).toBeInTheDocument()
    expect(within(a).queryByRole('button', { name: '前もって承認' })).toBeNull()
    const i = await row('broken')
    expect(within(i).getByText('使えません')).toBeInTheDocument()
    expect(within(i).getByText(/登録されていません/)).toBeInTheDocument()
    expect(within(i).queryAllByRole('button')).toEqual([])
  })

  it('承認する / 前もって承認 send exactly the version shown', async () => {
    const calls = stubApi(ownerCapabilities, { ...routes, [`POST ${base}/browser-skill-approvals`]: { body: ok({ ...waiting, status: 'approved' }) } })
    renderInCompany(<BrowserSkillsPage />)
    const w = await row('order-copy')
    await userEvent.click(within(w).getByRole('button', { name: '承認する' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1))
    await userEvent.click(within(await row('order-copy')).getByRole('button', { name: '前もって承認' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2))
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { skill: '.claude/skills/order-copy', declarationHash: HASH, files: 'git:abc', mode: 'per_run' },
      { skill: '.claude/skills/order-copy', declarationHash: HASH, files: 'git:abc', mode: 'pre_approved' },
    ])
  })

  it('取り消す asks first; キャンセル sends nothing', async () => {
    const calls = stubApi(ownerCapabilities, { ...routes, [`POST ${base}/browser-skill-approvals/revoke`]: { body: ok({ revoked: true }) } })
    renderInCompany(<BrowserSkillsPage />)
    const a = await row('order-close')
    await userEvent.click(within(a).getByRole('button', { name: /取り消す/ }))
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('この Skill の承認を取り消しますか？')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.filter((c) => c.method === 'POST')).toEqual([])
    await userEvent.click(within(a).getByRole('button', { name: /取り消す/ }))
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '取り消す' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1))
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: `${base}/browser-skill-approvals/revoke`, body: { skill: '.claude/skills/order-close' } })
  })

  it('two departments\' Skills of one name are two rows, each with its department, and each approves by its own path', async () => {
    const sales: BrowserSkillView = { ...waiting, path: '営業/.claude/skills/order-copy', department: '営業', files: 'git:sales' }
    const support: BrowserSkillView = { ...waiting, path: 'support/.claude/skills/order-copy', department: 'support', files: 'git:support' }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/browser-skill-approvals`]: { body: ok({ items: [waiting, sales, support] }) },
      [`POST ${base}/browser-skill-approvals`]: { body: ok({ ...support, status: 'approved' }) },
    })
    const { container } = renderInCompany(<BrowserSkillsPage />)
    await screen.findAllByText('order-copy')
    const rowOf = (path: string) => container.querySelector(`li[data-skill="${path}"]`) as HTMLElement
    expect(within(rowOf(waiting.path)).getByText('全社')).toBeInTheDocument()
    expect(within(rowOf(sales.path)).getByText('部署「営業」')).toBeInTheDocument()
    expect(within(rowOf(support.path)).getByText('部署「support」')).toBeInTheDocument()
    await userEvent.click(within(rowOf(support.path)).getByRole('button', { name: '承認する' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1))
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ skill: 'support/.claude/skills/order-copy', declarationHash: HASH, files: 'git:support', mode: 'per_run' })
  })

  it('says plainly when the server could not look into every place; nothing said when it could (or an older server says nothing)', async () => {
    stubApi(ownerCapabilities, { [`GET ${base}/browser-skill-approvals`]: { body: ok({ items: [waiting], complete: false }) } })
    const { unmount } = renderInCompany(<BrowserSkillsPage />)
    expect(await screen.findByText(/すべての場所を確かめられませんでした/)).toBeInTheDocument()
    unmount()
    for (const body of [{ items: [waiting], complete: true }, { items: [waiting] }]) {
      stubApi(ownerCapabilities, { [`GET ${base}/browser-skill-approvals`]: { body: ok(body) } })
      const r = renderInCompany(<BrowserSkillsPage />)
      await screen.findAllByText('order-copy')
      expect(screen.queryByText(/すべての場所を確かめられませんでした/)).toBeNull()
      r.unmount()
    }
  })
})

// 「会社で使えるようにしてほしい手順」: a member's draft waiting for an owner / admin (services/browser-skill-requests.ts).
describe('会社で使えるようにしてほしい手順', () => {
  const RID = `bq_${'1'.repeat(32)}`
  const request = {
    id: RID, draftId: `bd_${'3'.repeat(32)}`, name: 'order-entry', domain: 'shop.example.test', skillPath: '.claude/skills/order-entry', state: 'pending',
    requestedBy: { userId: 'u_sakura', name: '佐倉 みどり' }, requestedAt: '2026-12-23T01:00:00.000Z',
    writes: ['/api/orders に送る（作る・保存する）：1回まで'], neverRead: ['/api/cards/{n}'], afterRead: ['/api/orders/{created}'], accountMarker: '店舗A',
    declaration: 'domain: shop.example.test\n', steps: '# 注文の登録\n1. 注文の画面を開く\n',
    domainRegistered: true, decidedBy: null, decidedAt: null, mode: null, mine: false,
  }
  const reqRoutes = (r: typeof request) => ({
    ...routes,
    [`GET ${base}/browser-skill-requests`]: { body: ok({ requests: [r, { ...r, id: `bq_${'2'.repeat(32)}`, name: 'old-entry', state: 'approved' }] }) },
    [`POST ${base}/browser-skill-requests/${RID}/approve`]: { body: ok({ ...r, state: 'approved', mode: 'pre_approved' }) },
    [`POST ${base}/browser-skill-requests/${RID}/decline`]: { body: ok({ ...r, state: 'declined' }) },
  })

  it('lists only what still waits, with who asked, the writes and the steps; one press approves, 前もって承認 unless turned off', async () => {
    const calls = stubApi(ownerCapabilities, reqRoutes(request))
    renderInCompany(<BrowserSkillsPage />)
    const li = (await screen.findByText('order-entry')).closest('li[data-request]') as HTMLElement
    expect(screen.queryByText('old-entry')).toBeNull()
    // A new one is not said to take another's place.
    expect(within(li).queryByText(/入れ替わります/)).toBeNull()
    expect(within(li).getByText(/佐倉 みどり/)).toBeInTheDocument()
    expect(within(li).getByText('/api/orders に送る（作る・保存する）：1回まで')).toBeInTheDocument()
    expect(within(li).getByText(/注文の画面を開く/)).toBeInTheDocument()
    // What it may read, as 「Skill の承認」 shows an approved one.
    expect(within(li).getByText(/読んではいけないアドレス：\/api\/cards\/\{n\}/)).toBeInTheDocument()
    expect(within(li).getByText(/書いたあとに読み直すアドレス：\/api\/orders\/\{created\}/)).toBeInTheDocument()
    expect(within(li).getByText(/アカウントの目印：店舗A/)).toBeInTheDocument()
    await userEvent.click(within(li).getByRole('button', { name: '会社で使えるようにする' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/approve'))?.body).toEqual({ mode: 'pre_approved' }))
  })

  it('one that takes the place of the steps in use says so', async () => {
    stubApi(ownerCapabilities, reqRoutes({ ...request, replaces: true } as typeof request))
    renderInCompany(<BrowserSkillsPage />)
    expect(await screen.findByText(/いまの手順と入れ替わります/)).toBeInTheDocument()
  })

  it('turned off, the approval asks each run; 見送る declines', async () => {
    const calls = stubApi(ownerCapabilities, reqRoutes(request))
    renderInCompany(<BrowserSkillsPage />)
    const li = (await screen.findByText('order-entry')).closest('li[data-request]') as HTMLElement
    await userEvent.click(within(li).getByRole('switch'))
    await userEvent.click(within(li).getByRole('button', { name: '会社で使えるようにする' }))
    await waitFor(() => expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/approve'))?.body).toEqual({ mode: 'per_run' }))
    await userEvent.click(within(li).getByRole('button', { name: '見送る' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/decline'))).toBe(true))
  })

  it('requests that could not be read are said so, with a retry (never an empty-looking page)', async () => {
    stubApi(ownerCapabilities, { ...routes, [`GET ${base}/browser-skill-requests`]: { status: 500, body: { error: 'x' } } })
    renderInCompany(<BrowserSkillsPage />)
    expect(await screen.findByText(/読み込めませんでした/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'もう一度読む' })).toBeInTheDocument()
  })

  it('a site not in the company\'s list says so and cannot be approved yet', async () => {
    stubApi(ownerCapabilities, reqRoutes({ ...request, domainRegistered: false }))
    renderInCompany(<BrowserSkillsPage />)
    const li = (await screen.findByText('order-entry')).closest('li[data-request]') as HTMLElement
    expect(within(li).getByText(/まだ会社のブラウザ操作の一覧にありません/)).toBeInTheDocument()
    expect(within(li).getByRole('button', { name: '会社で使えるようにする' })).toBeDisabled()
  })

  it('「まとめて押せるようにする」: only a pre-approved Skill\'s sends, only with where a wrong one is taken back; one press takes it off', async () => {
    const send = { write: 2, line: '/api/loans に送る：1回まで', mark: null }
    const user = userEvent.setup()
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/browser-skill-approvals`]: { body: ok({ items: [{ ...waiting, sends: [send] }, { ...approved, sends: [send, { ...send, write: 3, line: '/api/returns に送る：1回まで', mark: { undoWords: '返却の一覧の［取り下げる］', byName: '山田 花子', at: '2026-11-25T01:00:00.000Z' } }] }] }) },
      [`POST ${base}/browser-skill-approvals/marks`]: { body: ok(approved) },
    })
    renderInCompany(<BrowserSkillsPage />)
    const r = await row('order-close')
    expect((await row('order-copy')).querySelector('[data-send-marks]')).toBeNull()
    await user.click(within(r).getByRole('button', { name: 'まとめて押せるようにする' }))
    const go = within(r).getByRole('button', { name: 'まとめて押せるようにする' })
    expect(go).toBeDisabled()
    await user.type(within(r).getByLabelText('間違えて送った時に、取り消す所'), '申請の一覧')
    expect(go).toBeDisabled()
    await user.click(within(r).getByRole('checkbox', { name: '社外の人には届かず、契約にもならないことを確かめました' }))
    await user.click(go)
    const marks = () => calls.filter((c) => c.url.endsWith('/marks')).map((c) => c.body)
    await waitFor(() => expect(marks()).toEqual([{ skill: '.claude/skills/order-close', declarationHash: HASH, write: 2, undoWords: '申請の一覧', inHouse: true }]))
    await user.click(within(await row('order-close')).getByRole('button', { name: '1件ずつに戻す' }))
    await waitFor(() => expect(marks()[1]).toEqual({ skill: '.claude/skills/order-close', declarationHash: HASH, write: 3, undoWords: null }))
  })

  it('its text edited since the approval: the mark in force is still shown and taken off here; after 取り消し nothing is', async () => {
    const mark = { undoWords: '返却の一覧の［取り下げる］', byName: '山田 花子', at: '2026-11-25T01:00:00.000Z' }
    const edited: BrowserSkillView = { ...approved, status: 'text_changed', sends: [{ write: 2, line: '/api/loans に送る：1回まで', mark }] }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/browser-skill-approvals`]: { body: ok({ items: [
        edited,
        { ...edited, name: 'asked-each-run', path: '.claude/skills/asked-each-run', approval: { ...approved.approval!, mode: 'per_run' } },
        { ...edited, name: 'taken-back', path: '.claude/skills/taken-back', status: 'revoked', approval: null },
      ] }) },
      [`POST ${base}/browser-skill-approvals/marks`]: { body: ok(edited) },
    })
    renderInCompany(<BrowserSkillsPage />)
    for (const name of ['asked-each-run', 'taken-back']) expect((await row(name)).querySelector('[data-send-marks]'), name).toBeNull()
    await userEvent.click(within(await row('order-close')).getByRole('button', { name: '1件ずつに戻す' }))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/marks'))?.body).toEqual({ skill: '.claude/skills/order-close', declarationHash: HASH, write: 2, undoWords: null }))
  })
})
