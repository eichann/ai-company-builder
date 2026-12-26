// 「だれがどのサイトを使ったか」: linked from 「ブラウザ操作」; a member or a department manager sees nothing and nothing is asked;
// a send nobody knows the end of comes first, says whom to ask and has no answer to press; the result is what became of
// the sends, not what the AI said; steps open in everyday words; narrowing asks the server; older ones left out are said to be.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import AgentBrowserPage from '@/app/companies/[id]/advanced/ai-safety/browser/page'
import BrowserUsesPage from '@/app/companies/[id]/advanced/ai-safety/browser/uses/page'
import { runLines, runResult, sendWords } from '@/lib/agent-browser-uses'
import type { BrowserRunSend, BrowserRunsList, BrowserRunView, Capabilities } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/ai-safety/browser/uses`,
  useSearchParams: () => new URLSearchParams(),
}))

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, answer: (url: URL) => Reply | undefined = () => undefined) {
  const routes = companyRoutes(caps) as Record<string, Reply>
  const asked: URL[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://console.test')
    if (url.pathname.endsWith('/browser-runs')) asked.push(url)
    const reply = answer(url) ?? routes[`${init?.method ?? 'GET'} ${String(input)}`] ?? { status: 404, body: { error: 'no fixture' } }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return asked
}
const runsAre = (list: BrowserRunsList) => (url: URL) => (url.pathname === `${base}/browser-runs` ? { body: ok(list) } : undefined)

const send = (outcome: BrowserRunSend['outcome'], more: Partial<BrowserRunSend> = {}): BrowserRunSend => ({ outcome, answer: null, inDoubt: false, ...more })
const run = (id: string, more: Partial<BrowserRunView> = {}): BrowserRunView => ({
  id, userId: 'u_tanaka', name: '田中 太郎', host: 'shop.example.test', state: 'done', reason: null,
  startedAt: '2026-12-20T01:00:00.000Z', endedAt: '2026-12-20T01:05:00.000Z', steps: [], writes: [], skill: null, preview: false, sends: [], ...more,
})
const doubtful = run('bo_1', { host: 'forms.example.net', name: '佐藤 花子', userId: 'u_sato', state: 'stopped', reason: 'write-unknown', sends: [send('unknown', { inDoubt: true })] })
const listed = run('bo_2', {
  skill: '営業/.claude/skills/order-copy', sends: [send('done'), send('site-refused')],
  steps: [{ page: '/orders/{n}', action: 'type', label: '数量' }, { page: '/orders/{n}', action: 'click', label: '保存' }],
  writes: [{ after: 2, frame: 1, method: 'POST', page: '/orders/{n}', outcome: 'done' }],
})
const all: BrowserRunsList = {
  runs: [listed, doubtful], unanswered: [doubtful], more: false,
  people: [{ userId: 'u_tanaka', name: '田中 太郎' }, { userId: 'u_sato', name: '佐藤 花子' }], hosts: ['forms.example.net', 'shop.example.test'],
}

describe('だれがどのサイトを使ったか', () => {
  it('a log that ran out of room says so where it stops; the sends after it still follow', () => {
    const texts = (more: Partial<BrowserRunView>) => runLines({ ...listed, ...more }).map((l) => l.text)
    const whole = texts({})
    expect(texts({ stepsLeftOut: 12 })).toEqual([...whole.slice(0, 2), '手順が多かったため、ここから先の12手は記録していません', ...whole.slice(2)])
    expect(whole).toHaveLength(3)
  })

  it('a list of sends that is full says so at its end, with how many more the server knows were sent', () => {
    const write = (outcome: 'done' | 'refused') => ({ after: 2, frame: 1, method: 'POST' as const, page: '/orders/{n}', outcome })
    const last = (done: number, refused: number, sends: number) =>
      runLines({ ...listed, writes: [...Array(refused).fill(write('refused')), ...Array(done).fill(write('done'))], sends: [...Array(sends).fill(send('done')), send('not-sent')] }).at(-1)?.text
    expect(last(60, 0, 72)).toBe('ここに並ぶのは、送った分とアプリが止めた分を合わせて60回までです。ほかに12回送っています')
    expect(last(10, 50, 13)).toBe('ここに並ぶのは、送った分とアプリが止めた分を合わせて60回までです。ほかに3回送っています')
    expect(last(10, 50, 10)).toBe('ここに並ぶのは、送った分とアプリが止めた分を合わせて60回までです')
    expect(last(59, 0, 59)).toBe('送った（サイトが受け取りました）')
  })

  it('is linked from 「ブラウザ操作」', async () => {
    stubApi(ownerCapabilities, (url) => (url.pathname === `${base}/agent-browser` ? { body: ok({ settings: { mode: 'off', sites: [] }, overrides: [], updatedAt: null, updatedBy: null, history: [] }) } : undefined))
    renderInCompany(<AgentBrowserPage />)
    expect(await screen.findByRole('link', { name: /だれがどのサイトを使ったか/ })).toHaveAttribute('href', '/companies/co_123/advanced/ai-safety/browser/uses')
  })

  it('a member or a department manager sees nothing and nothing is asked', async () => {
    const asked = stubApi(managerCapabilities, runsAre(all))
    renderInCompany(<BrowserUsesPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(asked).toEqual([])
  })

  it('what nobody knows the end of comes first, once, with whose it is and nothing to answer it with', async () => {
    stubApi(ownerCapabilities, runsAre(all))
    renderInCompany(<BrowserUsesPage />)
    await screen.findByText('サイトに入ったか、まだ分からないもの（1件）')
    const [first, rest] = screen.getAllByRole('list').filter((l) => l.hasAttribute('aria-label'))
    expect(within(first).getAllByRole('listitem')).toHaveLength(1)
    expect(within(first).getByText('佐藤 花子')).toBeInTheDocument()
    expect(within(first).getByText('入ったか分からない')).toBeInTheDocument()
    expect(within(first).getAllByRole('button')).toHaveLength(1) // 手順 alone
    expect(within(rest).queryByText('佐藤 花子')).toBeNull()
    expect(within(rest).getByText('Skill：order-copy（部署「営業」）')).toBeInTheDocument()
    expect(within(rest).getByText('2回送った（うち1回は、サイトが受け付けませんでした）')).toBeInTheDocument()
  })

  it('a row opens its steps, the sends where they came, in everyday words', async () => {
    stubApi(ownerCapabilities, runsAre(all))
    renderInCompany(<BrowserUsesPage />)
    await userEvent.click(await screen.findByRole('button', { name: /田中 太郎/ }))
    const steps = within(screen.getByRole('list', { name: '手順' })).getAllByRole('listitem')
    expect(steps.map((s) => s.textContent)).toEqual(['1「数量」に入力した/orders/＊', '2「保存」を押した/orders/＊', '3送った（サイトが受け取りました）/orders/＊'])
  })

  it('narrowing asks the server; nothing found says so and can be undone', async () => {
    const none: BrowserRunsList = { ...all, runs: [], unanswered: [] }
    const asked = stubApi(ownerCapabilities, (url) => (url.pathname === `${base}/browser-runs` ? { body: ok(url.search ? none : all) } : undefined))
    renderInCompany(<BrowserUsesPage />)
    await userEvent.click(await screen.findByRole('combobox', { name: 'サイトで絞り込む' }))
    await userEvent.click(await screen.findByRole('option', { name: 'shop.example.test' }))
    expect(await screen.findByText('条件に合う記録はありません')).toBeInTheDocument()
    expect(asked.at(-1)?.searchParams.get('host')).toBe('shop.example.test')
    await userEvent.click(screen.getByRole('button', { name: '絞り込みを解除' }))
    expect(await screen.findByText('田中 太郎')).toBeInTheDocument()
  })

  it('older runs left out are said to be; none left out, nothing said', async () => {
    stubApi(ownerCapabilities, runsAre({ ...all, more: true }))
    const { unmount } = renderInCompany(<BrowserUsesPage />)
    expect(await screen.findByText(/これより古い記録があります/)).toBeInTheDocument()
    unmount()
    stubApi(ownerCapabilities, runsAre(all))
    renderInCompany(<BrowserUsesPage />)
    await screen.findByText('田中 太郎')
    expect(screen.queryByText(/これより古い記録があります/)).toBeNull()
  })

  it('no record yet, and a list that could not be read, are different words', async () => {
    stubApi(ownerCapabilities, runsAre({ runs: [], unanswered: [], more: false, people: [], hosts: [] }))
    const { unmount } = renderInCompany(<BrowserUsesPage />)
    expect(await screen.findByText('まだ記録はありません')).toBeInTheDocument()
    unmount()
    stubApi(ownerCapabilities, (url) => (url.pathname === `${base}/browser-runs` ? { status: 500, body: { error: 'x' } } : undefined))
    renderInCompany(<BrowserUsesPage />)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('読み込めませんでした'))
    expect(screen.queryByText('まだ記録はありません')).toBeNull()
  })
})

describe('the result is what became of the sends', () => {
  it('a doubt or a refusal of the site is never said to be 「できた」', () => {
    expect(runResult(run('a', { sends: [send('done'), send('unknown', { inDoubt: true })] }))).toBe('unknown')
    expect(runResult(run('a', { sends: [send('site-refused')] }))).toBe('refused')
    expect(runResult(run('a', { sends: [send('site-refused'), send('done')] }))).toBe('done')
    expect(runResult(run('a', { state: 'refused', reason: 'setting' }))).toBe('refused')
    expect(runResult(run('a', { state: 'timed_out', reason: 'timeout' }))).toBe('stopped')
    expect(runResult(run('a', { state: 'running' }))).toBe('running')
  })
  it('a refusal of the site nobody checked is still a doubt, and the member\'s answer speaks before it', () => {
    expect(sendWords([send('site-refused', { inDoubt: true })])).toBe('1回送った（入ったか分かりません）')
    expect(sendWords([send('site-refused', { answer: 'done' })])).toBe('1回送った（本人が「入っていた」と答えました）')
    expect(sendWords([send('site-refused', { answer: 'not_done' })])).toBe('1回送った（本人が「入っていなかった」と答えました）')
    expect(runResult(run('a', { sends: [send('site-refused', { answer: 'done' })] }))).toBe('done')
  })
  it('counts only what left, and gives the member\'s own answer', () => {
    expect(sendWords([send('not-sent')])).toBe('送っていません')
    expect(sendWords([send('unknown', { inDoubt: true })])).toBe('1回送った（入ったか分かりません）')
    expect(sendWords([send('done'), send('unknown', { answer: 'not_done' })])).toBe('2回送った（うち1回は、本人が「入っていなかった」と答えました）')
  })
})
