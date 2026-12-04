// 外から届く知らせ (outside-works.md, webhooks.md): an endpoint's secret is shown once and gone when closed; the
// emergency revocation asks first; a kind of work's responsible member and day's cap go to the server as chosen, a bad
// cap is never sent, and over the cap the page says the events wait; events and works by id, state and time only.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { OutsidePage } from '@/components/outside/outside-page'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok } from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/outside`,
  useSearchParams: () => new URLSearchParams(),
}))

const endpoint = {
  id: 'wh_1', pluginId: 'sample-inbox', label: 'サンプルの受信箱', url: 'https://acb.example/api/webhooks/wh_1', enabled: true, problem: null,
  eventTypes: ['mail_arrived'], secretVersion: 3, previousValidUntil: null, lastReceivedAt: '2026-12-01T01:00:00.000Z', ignored: null,
  createdAt: 'x', createdBy: 'u_owner', secretSetAt: 'x', secretSetBy: 'u_owner', updatedAt: 'x', updatedBy: 'u_owner',
}
const events = [
  { id: 'e1', pluginId: 'sample-inbox', endpointId: 'wh_1', externalId: 'evt_100', type: 'mail_arrived', test: false, envelopeVersion: 1, pluginVersion: '1.0.0',
    occurredAt: '2026-12-01T01:00:00.000Z', receivedAt: '2026-12-01T01:00:01.000Z', fields: { thread_ref: 'T-1' }, state: 'received', routedWorkId: null },
]
const route = (over: Record<string, unknown> = {}) => ({
  pluginId: 'sample-inbox-desk', work: 'reply', label: '返事の下書き', startOn: ['mail_arrived'], responsibleUserId: 'u_member', enabled: true,
  enabledAt: 'x', dailyCap: 50, madeToday: 50, waiting: 3, problem: 'daily-cap-reached', ...over,
})
const routes = (over: Record<string, unknown> = {}) => ({
  ...companyRoutes(),
  [`GET ${base}/webhook-endpoints`]: { body: ok({ endpoints: [endpoint], events, nextBefore: null }) },
  [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [route()] }) },
  [`GET ${base}/outside-works?scope=all`]: { body: ok({ works: [] }) },
  [`GET ${base}/plugins`]: { body: ok({ plugins: [] }) },
  [`GET ${base}/outside-work-counts?days=14`]: { body: ok({ days: [], kinds: [] }) },
  ...over,
})

describe('外から届く知らせ', () => {
  it('shows the URL, the events by state and time, and the day\'s cap reached with the events waiting', async () => {
    mockApi(routes())
    renderInCompany(<OutsidePage />)
    expect(await screen.findByText('https://acb.example/api/webhooks/wh_1')).toBeInTheDocument()
    expect(screen.getByText('evt_100')).toBeInTheDocument()
    expect(screen.getByText('待っています')).toBeInTheDocument()
    expect(screen.getByText(/今日の上限に達しました/)).toBeInTheDocument()
    expect(screen.getByText(/今日：50 \/ 50 件の仕事・待っている知らせ 3 件/)).toBeInTheDocument()
    // Never a body: the fields' values are not on the page.
    expect(screen.queryByText('T-1')).toBeNull()
  })

  it('a rotation shows the new secret once; closing forgets it; the emergency revocation asks first', async () => {
    const { calls } = mockApi(routes({
      [`POST ${base}/webhook-endpoints/wh_1/secret`]: { body: ok({ endpoint, secret: 'whsec_dGVzdA' }) },
      [`POST ${base}/webhook-endpoints/wh_1/revoke`]: { body: ok({ endpoint, secret: 'whsec_bmV3' }) },
    }))
    renderInCompany(<OutsidePage />)
    await userEvent.click(await screen.findByRole('button', { name: /秘密を作り直す/ }))
    expect(await screen.findByTestId('webhook-secret')).toHaveTextContent('whsec_dGVzdA')
    expect(calls.find((c) => c.url.endsWith('/secret'))?.body).toEqual({ secretVersion: 3 })
    await userEvent.click(screen.getByRole('button', { name: /入れました/ }))
    expect(screen.queryByTestId('webhook-secret')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '今すぐ秘密を無効にする' }))
    expect(calls.some((c) => c.url.endsWith('/revoke'))).toBe(false)
    await userEvent.click(await screen.findByRole('button', { name: '今すぐ無効にする' }))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/revoke'))?.body).toEqual({ secretVersion: 3 }))
    expect(await screen.findByTestId('webhook-secret')).toHaveTextContent('whsec_bmV3')
  })

  it('the responsible member and the cap are sent as chosen; a cap out of range is never sent', async () => {
    const { calls } = mockApi(routes({
      [`PUT ${base}/plugins/sample-inbox-desk/works/reply/route`]: { body: ok({ routes: [route({ dailyCap: 80, problem: null, madeToday: 53, waiting: 0 })] }) },
    }))
    renderInCompany(<OutsidePage />)
    const cap = await screen.findByLabelText('1日の上限（仕事の数）')
    await userEvent.clear(cap)
    await userEvent.type(cap, '0')
    expect(screen.getByText(/1日の上限は 1〜1000 の整数です/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.clear(cap)
    await userEvent.type(cap, '80')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ responsibleUserId: 'u_member', enabled: true, dailyCap: 80, backupUserIds: [], handoverMinutes: 5 }))
  })

  it('the last two weeks: per kind, how the works ended in plain words — counts only, never a person', async () => {
    mockApi(routes({
      [`GET ${base}/outside-work-counts?days=14`]: { body: ok({ days: ['2026-12-10'], kinds: [{
        pluginId: 'sample-inbox-desk', work: 'reply', label: '返事の下書き',
        total: { done: { drafted: 7 }, to_person: { not_taken: 2, refused: 1 }, waiting: { open: 1 } }, byDay: {},
      }] }) },
    }))
    renderInCompany(<OutsidePage />)
    expect(await screen.findByText('下書きを置いた：7 件')).toBeInTheDocument()
    expect(screen.getByText('人に戻った：3 件')).toBeInTheDocument()
    expect(screen.getByText(/担当の PC で受け取られなかった 2、相手に断られた（手順の文を直す手がかり） 1/)).toBeInTheDocument()
    expect(screen.getByText(/人の評価には使いません/)).toBeInTheDocument()
    expect(screen.queryByText(/止めた/)).toBeNull()
  })
})
