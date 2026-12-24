// 「表に写す」 of a business (owner decisions 2026-12-23): the AI hands the admin this page with a company spreadsheet's
// link; the page checks who can open it at once (nothing written) and shows what ACB would add; one press of ［認める］
// chooses it. Only a file the company alone opens (or with the groups shown) can be chosen; pasting a link by hand stays
// as the way without such a page link; rows left behind are emptied with the pressing admin's own account behind a
// confirmation; a business without a sheet shows nothing.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BusinessDetailPage } from '@/components/business/business-pages'
import type { PluginListItem, PluginSheetsView, SheetDestinationView } from '@/lib/api'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/lib/auth-context'
import { CompanyProvider } from '@/lib/company-context'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { COMPANY_ID } from './fixtures'
import { ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

const LINK = 'https://docs.google.com/spreadsheets/d/abc123/edit'
const nav = vi.hoisted(() => ({ query: 'tab=settings' }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/companies/co_123/business/sales', useSearchParams: () => new URLSearchParams(nav.query) }))
afterEach(() => { vi.restoreAllMocks(); nav.query = 'tab=settings' })

const item: PluginListItem = {
  id: 'sales',
  versions: [{ id: 'sales', label: '法人営業', version: '1.0.0', kind: 'official', role: 'business', description: null, service: '', host: '', scopes: [], operationScopes: {}, types: ['deal'], operations: [], fingerprint: 'f', stopped: false, connector: null }],
  install: { version: '1.0.0', enabled: true, keyId: null, mappingVersion: 0, connectionId: 'c', accountId: null, managedSince: null, updatedAt: '2026-12-11T00:00:00.000Z', updatedBy: 'u_owner', problem: null },
}
const place = (over: Partial<SheetDestinationView> = {}): SheetDestinationView => ({
  id: 'd1', link: `${LINK}#gid=7`, approvedBy: 'u_owner', approvedAt: '2026-12-23T00:00:00.000Z', groups: [], endedAt: null, endReason: null, toEmpty: 0, notEmptied: 0, notEmptiedReason: null, viewers: null, ...over,
})
const view = (current: SheetDestinationView | null, left: SheetDestinationView[] = [], viewersChosen = false): PluginSheetsView => ({
  pluginId: 'sales', sheets: [{ name: 'forecast', label: '係数表', typeLabel: '案件', declared: true, viewersChosen, headings: ['ACB の番号', '名前', '確度', '金額'], current, left }],
})

type Reply = { status?: number; body: unknown }
function stub(sheets: PluginSheetsView, more: Record<string, Reply | ((call: Call) => Reply)> = {}) {
  const all: Record<string, Reply | ((call: Call) => Reply)> = {
    ...companyRoutes(ownerCapabilities),
    [`GET ${base}/plugins`]: { body: ok({ plugins: [item] }) },
    [`GET ${base}/plugins/sales`]: { body: ok({ plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
    [`GET ${base}/plugins/sales/sheets`]: { body: ok(sheets) },
    [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [] }) },
    ...more,
  }
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url: decodeURIComponent(String(input)), headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = all[`${call.method} ${call.url}`]
    const reply = !route ? { status: 404, body: { error: `no fixture for ${call.method} ${call.url}` } } : typeof route === 'function' ? route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}
const posts = (calls: Call[], end: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(end))
const section = () => screen.findByRole('region', { name: '表に写す' })

describe('表に写す', () => {
  it('AI が渡したリンクは開いた時に確かめて案を出し、［認める］1回で決まる', async () => {
    nav.query = `tab=settings&sheet=forecast&link=${encodeURIComponent(LINK)}`
    const calls = stub(view(null), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: { body: ok(view(place())) },
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText('会社の人だけが開ける表です。')).toBeInTheDocument()
    expect(posts(calls, '/check')[0].body).toEqual({ link: LINK })
    expect(within(s).getByText('見出し：ACB の番号・名前・確度・金額')).toBeInTheDocument()
    expect(posts(calls, '/approve')).toHaveLength(0)
    await userEvent.click(within(s).getByRole('button', { name: '認める' }))
    await waitFor(() => expect(posts(calls, '/approve')).toHaveLength(1))
    expect(posts(calls, '/approve')[0].body).toEqual({ link: LINK, groups: [] })
    expect(await within(s).findByRole('link', { name: '表を開く' })).toHaveAttribute('href', `${LINK}#gid=7`)
  })

  it('まだ選んでいないグループが開ける表は、そのグループを言い、認めるとそのグループを送る', async () => {
    nav.query = `tab=settings&link=${encodeURIComponent(LINK)}`
    const calls = stub(view(null), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'new-group', groups: ['sales@div.example'], people: [], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: { body: ok(view(place())) },
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText(/グループ「sales@div\.example」の人が開ける表です/)).toBeInTheDocument()
    await userEvent.click(within(s).getByRole('button', { name: '認める' }))
    await waitFor(() => expect(posts(calls, '/approve')).toHaveLength(1))
    expect(posts(calls, '/approve')[0].body).toEqual({ link: LINK, groups: ['sales@div.example'] })
  })

  it.each([
    ['link', /リンクを知っている人なら誰でも開ける表です/],
    ['outside', /会社の外の人も開ける表です/],
    ['unknown', /確かめきれませんでした/],
  ])('%s の表は、直し方を言い、認められない', async (verdict, says) => {
    nav.query = `tab=settings&sheet=forecast&link=${encodeURIComponent(LINK)}`
    stub(view(null), { [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict, groups: [], people: [], companyWide: false }) } })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText(says)).toBeInTheDocument()
    expect(within(s).queryByRole('button', { name: '認める' })).toBeNull()
  })

  it('画面のリンクが別の表に変わったら、その表を確かめ直し、前の表は認めない', async () => {
    const OTHER = 'https://docs.google.com/spreadsheets/d/other456/edit'
    nav.query = `tab=settings&sheet=forecast&link=${encodeURIComponent(LINK)}`
    const calls = stub(view(null), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: { body: ok(view(place())) },
    })
    const r = renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    await within(s).findByRole('button', { name: '認める' })
    nav.query = `tab=settings&sheet=forecast&link=${encodeURIComponent(OTHER)}`
    // The same page, its address changed (a new link handed over): rendered again, not mounted anew.
    r.rerender(<TooltipProvider><AuthProvider><CompanyProvider companyId={COMPANY_ID}><BusinessDetailPage pluginId="sales" /></CompanyProvider></AuthProvider></TooltipProvider>)
    const s2 = await section()
    await waitFor(() => expect(posts(calls, '/check').at(-1)?.body).toEqual({ link: OTHER }))
    await userEvent.click(await within(s2).findByRole('button', { name: '認める' }))
    await waitFor(() => expect(posts(calls, '/approve')).toHaveLength(1))
    expect(posts(calls, '/approve')[0].body).toEqual({ link: OTHER, groups: [] })
  })

  it('認めるのを断られたら、確かめた案は消え、もう一度確かめるまで押せない', async () => {
    nav.query = `tab=settings&sheet=forecast&link=${encodeURIComponent(LINK)}`
    stub(view(null), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: { status: 409, body: { error: 'この表を開ける人が、確かめたときと変わっています。もう一度確かめてください', code: 'SHEET_AUDIENCE_CHANGED' } },
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    await userEvent.click(await within(s).findByRole('button', { name: '認める' }))
    await waitFor(() => expect(within(s).queryByRole('button', { name: '認める' })).toBeNull())
    expect(within(s).getByRole('button', { name: '確かめる' })).toBeInTheDocument()
  })

  it('ページのリンクが無いときは、表のリンクを貼って確かめられる', async () => {
    const calls = stub(view(null), { [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: false }) } })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(posts(calls, '/check')).toHaveLength(0)
    await userEvent.type(within(s).getByLabelText('表のリンク'), LINK)
    await userEvent.click(within(s).getByRole('button', { name: '確かめる' }))
    expect(await within(s).findByRole('button', { name: '認める' })).toBeInTheDocument()
    expect(posts(calls, '/check')[0].body).toEqual({ link: LINK })
  })

  it('残った行は、確かめてから押した人のアカウントで空にし、残りの件数を言う', async () => {
    let emptied = false
    const calls = stub(view(place({ toEmpty: 3, notEmptied: 3, notEmptiedReason: 'keeper-gone' })), {
      [`POST ${base}/plugins/sales/sheet-places/d1/empty`]: () => { emptied = true; return { body: ok({ emptied: 3, left: 0, reason: null }) } },
      [`GET ${base}/plugins/sales/sheets`]: () => ({ body: ok(view(place(emptied ? {} : { toEmpty: 3, notEmptied: 3, notEmptiedReason: 'keeper-gone' }))) }),
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText(/3 件、まだ表に残っています。空にできていない理由：写し先を決めた人が、いまは管理者ではありません/)).toBeInTheDocument()
    await userEvent.click(within(s).getByRole('button', { name: '残った内容を消す' }))
    expect(posts(calls, '/empty')).toHaveLength(0)
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/あなたの Google のアカウントで空にします/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: '残った内容を消す' }))
    await waitFor(() => expect(posts(calls, '/empty')).toHaveLength(1))
    // Shown again from the server: nothing is left.
    await waitFor(() => expect(within(s).queryByRole('button', { name: '残った内容を消す' })).toBeNull())
  })

  it('「見られる人」がいる業務では、開ける人を名前で見せ、選んで［認める］1回で、その人たちだけの記録も写す', async () => {
    nav.query = `tab=settings&link=${encodeURIComponent(LINK)}`
    const calls = stub(view(null, [], true), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: ['sato@example.com', 'outsider@example.com'], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: { body: ok(view(place())) },
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText('開ける人：佐藤 花子、outsider@example.com')).toBeInTheDocument()
    const box = within(s).getByRole('checkbox', { name: /見せてよい/ })
    expect(box).not.toBeChecked()
    await userEvent.click(box)
    await userEvent.click(within(s).getByRole('button', { name: '認める' }))
    await waitFor(() => expect(posts(calls, '/approve')).toHaveLength(1))
    expect(posts(calls, '/approve')[0].body).toEqual({ link: LINK, groups: [], viewers: true })
  })

  it('会社の全員が開ける表では選べず、わけを言う', async () => {
    nav.query = `tab=settings&link=${encodeURIComponent(LINK)}`
    stub(view(null, [], true), { [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: true }) } })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByRole('checkbox', { name: /見せてよい/ })).toBeDisabled()
    expect(within(s).getByText(/会社の全員が開ける表なので/)).toBeInTheDocument()
    expect(within(s).getByRole('button', { name: '認める' })).toBeEnabled()
  })

  it('もう写している表でも、開ける人を見て1回押せば写し、やめられる。確かめられない時はそう言う', async () => {
    const chosen = (unseen: string | null = null) => view(place({ viewers: { allowed: true, by: 'u_owner', at: '2026-12-24T00:00:00.000Z', reason: null, unseen, fill: unseen ? { total: 12, done: 5, refused: 7, stopped: null } : null } }), [], true)
    const calls = stub(view(place(), [], true), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: ['sales@div.example'], people: ['tanaka@example.com'], companyWide: false }) },
      [`POST ${base}/plugins/sales/sheets/forecast/approve`]: (call) => ({ body: ok((call.body as { viewers: boolean }).viewers ? chosen('unreadable') : view(place(), [], true)) }),
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText('開ける人：田中 太郎')).toBeInTheDocument()
    expect(within(s).getByText(/グループの中にだれがいるかは、ここでは分かりません/)).toBeInTheDocument()
    await userEvent.click(within(s).getByRole('button', { name: '一部の人だけの記録も写す' }))
    expect(await within(s).findByText(/いま確かめられていません/)).toBeInTheDocument()
    expect(within(s).getByText(/12件中5件を写しました/)).toBeInTheDocument()
    expect(within(s).getByText(/ふつうは15分ほど/)).toBeInTheDocument()
    // Nothing is left to come: not promised.
    expect(within(s).getByText(/7件は写せませんでした/)).toBeInTheDocument()
    expect(within(s).queryByText(/残りは順に写します/)).toBeNull()
    await userEvent.click(within(s).getByRole('button', { name: '一部の人だけの記録は写さない' }))
    expect(await within(s).findByRole('button', { name: '一部の人だけの記録も写す' })).toBeInTheDocument()
    expect(posts(calls, '/approve').map((c) => c.body)).toEqual([{ viewers: true }, { viewers: false }])
  })

  it('会社の全員が開ける表になって写すのをやめた時は、そう言い、もう選べない', async () => {
    stub(view(place({ viewers: { allowed: false, by: 'acb', at: '2026-12-24T00:00:00.000Z', reason: 'company-wide', unseen: null, fill: null } }), [], true), {
      [`POST ${base}/plugins/sales/sheets/forecast/check`]: { body: ok({ verdict: 'company', groups: [], people: [], companyWide: true }) },
    })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const s = await section()
    expect(await within(s).findByText(/会社の全員が開ける表になったので/)).toBeInTheDocument()
    expect(await within(s).findByText(/会社の全員が開ける表なので/)).toBeInTheDocument()
    expect(within(s).queryByRole('button', { name: '一部の人だけの記録も写す' })).toBeNull()
  })

  it('表を使わない業務では、何も出さない', async () => {
    const calls = stub({ pluginId: 'sales', sheets: [] })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/plugins/sales/sheets'))).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('region', { name: '表に写す' })).toBeNull()
  })
})
