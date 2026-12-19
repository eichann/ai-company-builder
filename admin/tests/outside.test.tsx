// 外から届く知らせ, now on a connector's and a business's pages (管理画面の整理 段3; outside-works.md, webhooks.md): an endpoint's secret is shown once and gone when closed; the
// emergency revocation asks first; a kind of work's responsible member and day's cap go to the server as chosen, a bad
// cap is never sent, and over the cap the page says the events wait; events and works by id, state and time only.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import OutsideMoved from '@/app/companies/[id]/outside/page'
import { BusinessWorksSection } from '@/components/outside/business-works'
import { ConnectorIntakeSection } from '@/components/outside/connector-intake'
import { members } from './fixtures'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok } from './fixtures'
import { mockApi } from './mock-api'

const redirect = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  redirect,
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
const otherEvent = { ...events[0], id: 'e9', pluginId: 'another-inbox', externalId: 'evt_other' }
const work = (id: string, pluginId: string) => ({
  id, pluginId, work: 'reply', label: '返事の下書き', subject: `T-${id}`, responsibleUserId: 'u_member', state: 'open', stopCode: null, status: '進めています',
  attempt: 0, readyToWrite: false, createdAt: '2026-12-01T01:00:00.000Z', updatedAt: '2026-12-01T01:00:00.000Z', startedBy: 'event', closedBy: null, closedAt: null,
})
const routes = (over: Record<string, unknown> = {}) => ({
  ...companyRoutes(),
  // An older server ignores ?pluginId= and answers the whole company: the sections narrow again.
  [`GET ${base}/webhook-endpoints?pluginId=sample-inbox`]: { body: ok({ endpoints: [endpoint, { ...endpoint, id: 'wh_9', pluginId: 'another-inbox', url: 'https://acb.example/api/webhooks/wh_9' }], events: [...events, otherEvent], nextBefore: null }) },
  [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [route(), route({ pluginId: 'another-desk', label: 'ほかの業務の仕事' })] }) },
  [`GET ${base}/outside-works?scope=all&pluginId=sample-inbox-desk`]: { body: ok({ works: [work('w1', 'sample-inbox-desk'), work('w9', 'another-desk')] }) },
  [`GET ${base}/plugins`]: { body: ok({ plugins: [] }) },
  [`GET ${base}/outside-work-counts?days=14`]: { body: ok({ days: [], kinds: [] }) },
  ...over,
})

const intake = { webhook: true, polls: [{ name: 'events', every: '15m' }] }
const renderIntake = (i: typeof intake | { webhook: boolean; polls: never[] } | undefined = intake) =>
  renderInCompany(<ConnectorIntakeSection pluginId="sample-inbox" label="サンプルの受信箱" intake={i} usedBy={['見本の窓口']} />)
const renderWorks = () =>
  renderInCompany(<BusinessWorksSection pluginId="sample-inbox-desk" declared={[{ name: 'reply', label: '返事の下書き', startOn: ['mail_arrived'] }]} members={members} />)

describe('a connector\'s 知らせの受け取り方 (管理画面の整理 段3)', () => {
  it('shows its endpoint\'s URL, how often it reads, and its own events by state and time — never another connector\'s, never a body', async () => {
    mockApi(routes())
    renderIntake()
    expect(await screen.findByText('https://acb.example/api/webhooks/wh_1')).toBeInTheDocument()
    expect(screen.getByText('15分ごとに読みにいく')).toBeInTheDocument()
    expect(screen.getByText('evt_100')).toBeInTheDocument()
    expect(screen.getByText('待っています')).toBeInTheDocument()
    expect(screen.queryByText('evt_other')).toBeNull()
    expect(screen.queryByText('https://acb.example/api/webhooks/wh_9')).toBeNull()
    expect(screen.queryByText('T-1')).toBeNull()
  })

  it('a connector that cannot take an endpoint (it only reads its list) is never offered one', async () => {
    const { calls } = mockApi(routes({ [`GET ${base}/webhook-endpoints?pluginId=sample-inbox`]: { body: ok({ endpoints: [], events: [], nextBefore: null }) } }))
    renderIntake({ webhook: false, polls: [] })
    expect(await screen.findByText('外のサービスから送ってもらう受け口です。このつなぎ先は受け口を使わないので、作る必要はありません。')).toBeInTheDocument()
    expect(screen.getByText('要りません')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /の受け口を作る/ })).toBeNull()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('a list of events that cannot be read says so (never 「まだ届いていません」), also for a connector without an endpoint', async () => {
    mockApi(routes({ [`GET ${base}/webhook-endpoints?pluginId=sample-inbox`]: { status: 500, body: { error: 'x' } } }))
    renderIntake({ webhook: false, polls: [] })
    expect(await screen.findByText('外のサービスから送ってもらう受け口です。このつなぎ先は受け口を使わないので、作る必要はありません。')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('まだ届いていません。')).toBeNull())
    expect(await screen.findByRole('button', { name: /再読み込み/ })).toBeInTheDocument()
  })

  it('one that can is offered one (sent with its id); an older server that does not say keeps today\'s offer', async () => {
    const { calls } = mockApi(routes({
      [`GET ${base}/webhook-endpoints?pluginId=sample-inbox`]: { body: ok({ endpoints: [], events: [], nextBefore: null }) },
      [`POST ${base}/webhook-endpoints`]: { body: ok({ endpoint, secret: 'whsec_dGVzdA' }) },
    }))
    renderIntake()
    // The badge is there from the first drawing (it follows the declaration); the button only once the endpoints are read.
    expect(await screen.findByText('おすすめ（すぐ届きます）')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: '「サンプルの受信箱」の受け口を作る' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ pluginId: 'sample-inbox' }))
    expect(await screen.findByTestId('webhook-secret')).toHaveTextContent('whsec_dGVzdA')
    renderIntake(undefined)
    expect(await screen.findAllByRole('button', { name: '「サンプルの受信箱」の受け口を作る' })).not.toHaveLength(0)
  })

  it('a rotation shows the new secret once; closing forgets it; the emergency revocation asks first', async () => {
    const { calls } = mockApi(routes({
      [`POST ${base}/webhook-endpoints/wh_1/secret`]: { body: ok({ endpoint, secret: 'whsec_dGVzdA' }) },
      [`POST ${base}/webhook-endpoints/wh_1/revoke`]: { body: ok({ endpoint, secret: 'whsec_bmV3' }) },
    }))
    renderIntake()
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
})

describe('a business\'s 知らせから始まる仕事 (管理画面の整理 段3)', () => {
  it('shows only this business\'s kinds and works, and the day\'s cap reached with the events waiting', async () => {
    mockApi(routes())
    renderWorks()
    expect(await screen.findByText(/今日の上限に達しました/)).toBeInTheDocument()
    expect(screen.getByText(/今日：50 \/ 50件・待っている知らせ 3件/)).toBeInTheDocument()
    expect(screen.queryByText('ほかの業務の仕事')).toBeNull()
    expect(await screen.findByText('T-w1')).toBeInTheDocument()
    expect(screen.queryByText('T-w9')).toBeNull()
  })

  it('a kind whose AI will not start the works says why in plain words (the company\'s or the member\'s switch)', async () => {
    mockApi(routes({ [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [route({ problem: 'auto-run-member-off' })] }) } }))
    renderWorks()
    expect(await screen.findByText(/担当者が自分の「AI が自動で進める」を切っています/)).toBeInTheDocument()
  })

  it('the responsible member and the cap are sent as chosen; a cap out of range is never sent', async () => {
    const { calls } = mockApi(routes({
      [`PUT ${base}/plugins/sample-inbox-desk/works/reply/route`]: { body: ok({ routes: [route({ dailyCap: 80, problem: null, madeToday: 53, waiting: 0 })] }) },
    }))
    renderWorks()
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

  it('the last two weeks: this business\'s kinds, in plain words — counts only, never a person', async () => {
    mockApi(routes({
      [`GET ${base}/outside-work-counts?days=14`]: { body: ok({ days: ['2026-12-10'], kinds: [
        { pluginId: 'sample-inbox-desk', work: 'reply', label: '返事の下書き', total: { done: { drafted: 7 }, to_person: { not_taken: 2, refused: 1 }, waiting: { open: 1 } }, byDay: {} },
        { pluginId: 'another-desk', work: 'reply', label: 'ほかの業務の数', total: { done: { drafted: 99 } }, byDay: {} },
      ] }) },
    }))
    renderWorks()
    expect(await screen.findByText('下書きを置いた：7 件')).toBeInTheDocument()
    expect(screen.getByText('人に戻った：3 件')).toBeInTheDocument()
    expect(screen.getByText(/担当の PC で受け取られなかった 2、相手に断られた（手順の文を直す手がかり） 1/)).toBeInTheDocument()
    expect(screen.getByText(/人の評価には使いません/)).toBeInTheDocument()
    expect(screen.queryByText('下書きを置いた：99 件')).toBeNull()
    // An outcome with no work is not listed.
    expect(screen.queryByText(/止めた/)).toBeNull()
  })
})

describe('the old address of 外から届く知らせ', () => {
  it('leads to 「業務」 (bookmarks and old links keep working)', async () => {
    await OutsideMoved({ params: Promise.resolve({ id: 'co_123' }) })
    expect(redirect).toHaveBeenCalledWith('/companies/co_123/business')
  })
})
