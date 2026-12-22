// 「止めた外部の読み込み先」 on 「ブラウザ操作」's page: nothing shows while nothing waits; each waiting host is one row
// that says what the page tried to load and whose PC found it, a program with its warning; ［追加する］ / ［追加しない］ send
// exactly that row's site and host, and adding reloads the site's setting (a form left open never saves the old list over
// it). Fictional hosts only.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import AgentBrowserPage from '@/app/companies/[id]/advanced/ai-safety/browser/page'
import type { AgentBrowserView, BrowserBlockedHostItem, Capabilities } from '@/lib/api'
import { BLOCKED_FIRST_SETTING_NOTE, BLOCKED_PROGRAM_NOTE, BLOCKED_TITLE } from '@/lib/agent-browser-blocked'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/ai-safety/browser`,
  useSearchParams: () => new URLSearchParams(),
}))

const view: AgentBrowserView = {
  settings: { mode: 'on', sites: [{ host: 'shop.example.test', level: 'write', assetHosts: [] }] },
  overrides: [], updatedAt: null, updatedBy: null, history: [], siteParts: [],
}
const program: BrowserBlockedHostItem = {
  site: 'shop.example.test', host: 'cdn.example.net', kind: 'script', firstSeenAt: '2026-12-23T01:00:00.000Z', lastSeenAt: '2026-12-23T02:00:00.000Z', count: 3, foundBy: '佐藤', firstSetting: true,
}
const picture: BrowserBlockedHostItem = { ...program, host: 'img.example.net', kind: 'part', count: 1, foundBy: null }

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, items: BrowserBlockedHostItem[] | 'fails') {
  let waiting = items
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, url, headers: {}, body })
    let reply: Reply | undefined = ({ ...companyRoutes(caps), [`GET ${base}/agent-browser`]: { body: ok(view) } } as Record<string, Reply>)[`${method} ${url}`]
    if (`${method} ${url}` === `GET ${base}/agent-browser/blocked-hosts`) reply = waiting === 'fails' ? { status: 500, body: { error: 'down' } } : { body: ok({ items: waiting }) }
    if (`${method} ${url}` === `POST ${base}/agent-browser/blocked-hosts/decide`) {
      waiting = waiting === 'fails' ? waiting : waiting.filter((i) => i.host !== body.host)
      reply = { body: ok({ items: waiting }) }
    }
    reply ??= { status: 404, body: { error: `no fixture for ${method} ${url}` } }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

describe('止めた外部の読み込み先', () => {
  it('shows nothing while nothing waits', async () => {
    const calls = stubApi(ownerCapabilities, [])
    renderInCompany(<AgentBrowserPage />)
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/agent-browser/blocked-hosts'))).toBe(true))
    expect(screen.queryByText(BLOCKED_TITLE)).not.toBeInTheDocument()
  })

  it('a list that did not load is said with a retry, never shown as empty', async () => {
    stubApi(ownerCapabilities, 'fails')
    renderInCompany(<AgentBrowserPage />)
    expect(await screen.findByRole('button', { name: /再読み込み/ })).toBeInTheDocument()
  })

  it('one row per host, a program with its warning; each press sends that row, and adding reloads the setting', async () => {
    const calls = stubApi(ownerCapabilities, [program, picture])
    renderInCompany(<AgentBrowserPage />)
    const list = await screen.findByRole('list', { name: BLOCKED_TITLE })
    const programRow = list.querySelector('li[data-blocked-host="cdn.example.net"]') as HTMLElement
    const pictureRow = list.querySelector('li[data-blocked-host="img.example.net"]') as HTMLElement
    expect(programRow).toHaveTextContent('「shop.example.test」のページが、外部からプログラムを読み込もうとしています（cdn.example.net・佐藤さんの PC で見つけました・3 回）')
    expect(within(programRow).getByText(BLOCKED_PROGRAM_NOTE)).toBeInTheDocument()
    expect(within(programRow).getByText(BLOCKED_FIRST_SETTING_NOTE)).toBeInTheDocument()
    expect(pictureRow).toHaveTextContent('画像や文字の形などを読み込もうとしています（img.example.net・メンバーの PC で見つけました）')
    expect(within(pictureRow).queryByText(BLOCKED_PROGRAM_NOTE)).not.toBeInTheDocument()

    const settingReads = () => calls.filter((c) => c.method === 'GET' && c.url === `${base}/agent-browser`).length
    const before = settingReads()
    await userEvent.click(within(programRow).getByRole('button', { name: '追加する' }))
    await waitFor(() => expect(settingReads()).toBe(before + 1))
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ site: 'shop.example.test', host: 'cdn.example.net', kind: 'script', add: true }])

    await userEvent.click(within(await screen.findByRole('list', { name: BLOCKED_TITLE })).getByRole('button', { name: '追加しない' }))
    await waitFor(() => expect(screen.queryByText(BLOCKED_TITLE)).not.toBeInTheDocument())
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)[1]).toEqual({ site: 'shop.example.test', host: 'img.example.net', kind: 'part', add: false })
    expect(settingReads()).toBe(before + 1)
  })
})
