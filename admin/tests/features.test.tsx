// 「詳しい設定 › 使う機能」 (records.md "Features on and off"; design 「左レールと記録のオンオフ」 4-2 / 4-3): one choice per
// kind of record — 最初から出す / 最初は出さない / 使わない, 会議 also 裏で読む — read from the company's feature (can it use
// it) and its 「画面に出す物」 最初の値 (what a member who never chose sees); nothing else is stored. Every change asks first
// and says how many screens it changes (the members who never chose); 使わない says past records stay and stops the
// kinds that share the feature; someone the server does not let change them reads only.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import FeaturesSettingsPage from '@/app/companies/[id]/advanced/features/page'
import type { Capabilities, FeaturesView, RecordSwitchDefaults } from '@/lib/api'
import { featuresChanged } from '@/lib/advanced'
import { DEFAULT_FEATURES, FEATURE_OFF_CONFIRM, FEATURE_WORDS } from '../../shared/core/features'
import { RECORD_SWITCHES, RECORD_SWITCH_FEATURE, RECORD_SWITCH_NAMES } from '../../shared/core/record-switches'
import { STARTING_SHAPES } from '../../shared/core/record-use'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/features`,
  useSearchParams: () => new URLSearchParams(),
}))

const featuresOf = (over: Partial<FeaturesView['features']> = {}, canEdit = true): FeaturesView => ({
  features: { ...DEFAULT_FEATURES, ...over }, canEdit, updatedAt: null, updatedBy: null, updatedByName: null,
})
const allOn = Object.fromEntries(RECORD_SWITCHES.map((s) => [s, 'on'])) as RecordSwitchDefaults['defaults']
const defaultsOf = (over: Partial<RecordSwitchDefaults['defaults']> = {}, canEdit = true, following = 3): RecordSwitchDefaults => ({
  defaults: { ...allOn, ...over }, canEdit, updatedAt: null, updatedBy: null, updatedByName: null,
  ...(canEdit ? { following: Object.fromEntries(RECORD_SWITCHES.map((s) => [s, following])) as RecordSwitchDefaults['following'], members: 5 } : {}),
})

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, features: FeaturesView, defaults: RecordSwitchDefaults) {
  let f = features
  let d = defaults
  const routes: Record<string, Reply | ((call: Call) => Reply)> = {
    ...companyRoutes(caps),
    [`GET ${base}/features`]: () => ({ body: ok(f) }),
    [`PUT ${base}/features`]: (call) => {
      const { feature, on } = call.body as { feature: keyof FeaturesView['features']; on: boolean }
      f = { ...f, features: { ...f.features, [feature]: on }, updatedAt: '2026-12-12T00:00:00.000Z' }
      return { body: ok(f) }
    },
    [`GET ${base}/record-switch-defaults`]: () => ({ body: ok(d) }),
    // The server writes both stores of one choice together (services/record-use.ts).
    [`PUT ${base}/record-use`]: (call) => {
      const { switch: which, use } = call.body as { switch: keyof RecordSwitchDefaults['defaults']; use: 'on' | 'hidden' | 'off' | 'unused' }
      const feature = RECORD_SWITCH_FEATURE[which]
      f = { ...f, features: { ...f.features, [feature]: use !== 'unused' } }
      if (use !== 'unused') d = { ...d, defaults: { ...d.defaults, [which]: use } }
      return { body: ok({ features: f, defaults: d }) }
    },
    [`PUT ${base}/record-switch-defaults`]: (call) => {
      const { switch: which, value } = call.body as { switch: keyof RecordSwitchDefaults['defaults']; value: 'on' }
      d = { ...d, defaults: { ...d.defaults, [which]: value }, updatedAt: '2026-12-12T00:00:00.000Z' }
      return { body: ok(d) }
    },
  }
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const call: Call = { method, url, headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = routes[`${method} ${url}`]
    const reply = !route ? { status: 404, body: { error: `no fixture for ${method} ${url}` } } : typeof route === 'function' ? route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT').map((c) => [c.url.split('/').at(-1), c.body])
const row = (which: (typeof RECORD_SWITCHES)[number]) => screen.getByRole('combobox', { name: RECORD_SWITCH_NAMES[which] })
async function choose(which: (typeof RECORD_SWITCHES)[number], label: string) {
  await userEvent.click(row(which))
  await userEvent.click(await screen.findByRole('option', { name: label }))
}

describe('使う機能', () => {
  it('reads each kind from the feature and the 最初の値: 使わない when the feature is off (both of the inbox\'s kinds), else the value', async () => {
    stubApi(ownerCapabilities, featuresOf({ inbox: false }), defaultsOf({ tasks: 'off', meetings: 'hidden' }))
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    expect(screen.getByText('会社で使う物と、アプリに最初から出すメニューを選びます。設定を変えても、これまでの内容は消えません。')).toBeInTheDocument()
    expect(row('tasks')).toHaveTextContent('最初は出さない')
    expect(row('meetings')).toHaveTextContent('裏で読む')
    expect(row('messages')).toHaveTextContent('使わない')
    expect(row('replyRequests')).toHaveTextContent('使わない')
    expect(row('decisions')).toHaveTextContent('最初から出す')
    // A feature with no kind of record keeps its switch (off by default).
    expect(screen.getByRole('switch', { name: FEATURE_WORDS.afterMeeting.name })).toHaveAttribute('aria-checked', 'false')
  })

  it('only 会議 offers 裏で読む', async () => {
    stubApi(ownerCapabilities, featuresOf(), defaultsOf())
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    await userEvent.click(row('tasks'))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['最初から出す', '最初は出さない', '使わない'])
    await userEvent.keyboard('{Escape}')
    await userEvent.click(row('meetings'))
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['最初から出す', '裏で読む', '最初は出さない', '使わない'])
  })

  it('a change of the 最初の値 says how many screens change and is sent only after 「変更する」', async () => {
    const calls = stubApi(ownerCapabilities, featuresOf(), defaultsOf({}, true, 4))
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })

    await choose('tasks', '最初は出さない')
    let dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('4人の画面が変わります（まだ自分で選んでいない人）。自分で選んだ人の画面は変わりません。')
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(puts(calls)).toEqual([])
    expect(row('tasks')).toHaveTextContent('最初から出す')

    await choose('tasks', '最初は出さない')
    dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(row('tasks')).toHaveTextContent('最初は出さない'))
    expect(puts(calls)).toEqual([['record-use', { switch: 'tasks', use: 'off' }]])
  })

  it('使わない turns the feature off (asking as a danger, saying past records stay and what stops with it) and keeps the 最初の値', async () => {
    const calls = stubApi(ownerCapabilities, featuresOf(), defaultsOf())
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    await choose('messages', '使わない')
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(FEATURE_OFF_CONFIRM)).toBeInTheDocument()
    expect(dialog).toHaveTextContent('「返事のお願い」も一緒に止まります')
    await userEvent.click(within(dialog).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(row('replyRequests')).toHaveTextContent('使わない'))
    expect(puts(calls)).toEqual([['record-use', { switch: 'messages', use: 'unused' }]])
  })

  // Review of the admin-departments PR (P2): 使える ↔ 使わない changes the screens of everyone — those who chose for
  // themselves too — so it is counted over the whole company, never as 「まだ自分で選んでいない人」 (0 when all chose).
  it('使わない ↔ 使う is counted over the whole company, also when everyone chose for themselves', async () => {
    stubApi(ownerCapabilities, featuresOf({ decisions: false }), defaultsOf({}, true, 0))
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    await choose('decisions', '最初から出す')
    const on = await screen.findByRole('dialog')
    expect(on).toHaveTextContent('会社の全員（5人）が使えるようになります')
    expect(on).toHaveTextContent('自分で「最初から出す」を選んでいた人の画面にも出ます')
    expect(on).not.toHaveTextContent('0人の画面が変わります')
    await userEvent.click(within(on).getByRole('button', { name: 'キャンセル' }))
    await choose('projects', '使わない')
    const off = await screen.findByRole('alertdialog')
    expect(off).toHaveTextContent('会社の全員（5人）が使えなくなり、自分で選んだ人の画面からも消えます')
    expect(off).not.toHaveTextContent('0人')
  })

  it('from 使わない: one request per choice — the server turns the feature on and sets the 最初の値 together', async () => {
    const calls = stubApi(ownerCapabilities, featuresOf({ decisions: false, projects: false }), defaultsOf())
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    await choose('decisions', '最初から出す')
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(row('decisions')).toHaveTextContent('最初から出す'))
    await choose('projects', '最初は出さない')
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '変更する' }))
    await waitFor(() => expect(row('projects')).toHaveTextContent('最初は出さない'))
    expect(puts(calls)).toEqual([
      ['record-use', { switch: 'decisions', use: 'on' }],
      ['record-use', { switch: 'projects', use: 'off' }],
    ])
  })

  it.each(['afterMeeting', 'workStories'] as const)('a feature with no menu of its own (%s): off at first, on at once, off after asking', async (feature) => {
    const calls = stubApi(ownerCapabilities, featuresOf(), defaultsOf())
    renderInCompany(<FeaturesSettingsPage />)
    const toggle = await screen.findByRole('switch', { name: FEATURE_WORDS[feature].name })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(toggle)
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'オフにする' }))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(puts(calls)).toEqual([['features', { feature, on: true }], ['features', { feature, on: false }]])
  })

  it('someone the server does not let change them reads them only and sends nothing', async () => {
    const calls = stubApi(managerCapabilities, featuresOf({}, false), defaultsOf({}, false))
    renderInCompany(<FeaturesSettingsPage />)
    await screen.findByRole('list', { name: '画面に出す物' })
    for (const which of RECORD_SWITCHES) expect(row(which)).toBeDisabled()
    expect(screen.getByRole('switch', { name: FEATURE_WORDS.afterMeeting.name })).toBeDisabled()
    expect(screen.getByText('変えられるのはオーナーと管理者だけです。')).toBeInTheDocument()
    expect(puts(calls)).toEqual([])
  })

  it('詳しい設定 counts it as 「変えています」 once any feature is off or any 最初の値 is not 最初から出す (業務に集中 included)', () => {
    expect(featuresChanged({ ...DEFAULT_FEATURES })).toBe(false)
    expect(featuresChanged({ ...DEFAULT_FEATURES }, allOn)).toBe(false)
    expect(featuresChanged({ ...DEFAULT_FEATURES, taskList: false }, allOn)).toBe(true)
    expect(featuresChanged({ ...DEFAULT_FEATURES }, { ...allOn, meetings: 'hidden' })).toBe(true)
    expect(featuresChanged({ ...DEFAULT_FEATURES }, STARTING_SHAPES.focus.defaults)).toBe(true)
    expect(featuresChanged({ ...DEFAULT_FEATURES }, STARTING_SHAPES.all.defaults)).toBe(false)
  })
})
