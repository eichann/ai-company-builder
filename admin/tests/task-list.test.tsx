// The company's task settings (stage 2 S6), since 管理画面の見直し in 「詳しい設定 › 仕事の進め方」 and
// 「会社の暦」: who sees the menu, that a department manager never loads (or changes) the company
// settings and may change membership (now on 「部署」) only where the server says so, and what a save sends.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import CalendarSettingsPage from '@/app/companies/[id]/advanced/calendar/page'
import WorkSettingsPage from '@/app/companies/[id]/advanced/work/page'
import { MembershipCard } from '@/components/departments/membership-card'
import { ADVANCED_ITEM, NAV_ITEMS, type NavContext } from '@/components/app/app-shell'
import type { AbsenceCreated, Capabilities, DepartmentMembersView, MemberAbsencesView, TaskSettingsView } from '@/lib/api'
import { defaultTaskSettings } from '../../shared/core/task-settings'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { departments, homeOf, managerCapabilities, ok, ownerCapabilities, quietOverview } from './fixtures'
import type { Call } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/work`,
  useSearchParams: () => new URLSearchParams(),
}))

const view: TaskSettingsView = { settings: defaultTaskSettings(), canEdit: true, updatedAt: null, updatedBy: null, updatedByName: null }

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, membership: (id: string) => DepartmentMembersView, extra: Record<string, Reply | ((call: Call) => Reply)> = {}) {
  const memberRoutes = Object.fromEntries(departments.map((d) => [`GET ${base}/departments/${d.id}/members`, { body: ok(membership(d.id)) }]))
  const routes = {
    ...companyRoutes(caps),
    ...memberRoutes,
    [`GET ${base}/task-settings`]: { body: ok(view) },
    [`GET ${base}/records/settings`]: { body: ok({ enabled: true, updatedAt: null }) },
    ...extra,
  } as Record<string, Reply | ((call: Call) => Reply)>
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

describe('the menu (管理画面の見直し 2-3)', () => {
  const shown = (c: NavContext) => [...NAV_ITEMS, ADVANCED_ITEM].filter((i) => !i.visible || i.visible(c)).map((i) => i.label)

  it('owners and admins: the places used day to day and 「詳しい設定」; a department manager ホーム・部署・フォルダ; a member ホーム・部署', () => {
    expect(shown({ isAdmin: true, isManager: false, canViewAgentEvents: true, hasCompanyFolder: true })).toEqual(['ホーム', 'メンバー', 'グループ管理', '部署', 'フォルダ', 'Skill', '業務', 'つなぎ先', '自動の仕事', '仕事の説明', '詳しい設定'])
    expect(shown({ isAdmin: false, isManager: true, canViewAgentEvents: true, hasCompanyFolder: true })).toEqual(['ホーム', '部署', 'フォルダ'])
    expect(shown({ isAdmin: false, isManager: false, canViewAgentEvents: false, hasCompanyFolder: true })).toEqual(['ホーム', '部署'])
  })

  it('a company without the shared folder has no 「フォルダ」 (nothing there to manage) and has 「Skill」', () => {
    expect(shown({ isAdmin: true, isManager: true, canViewAgentEvents: true, hasCompanyFolder: false })).toEqual(['ホーム', 'メンバー', 'グループ管理', '部署', 'Skill', '業務', 'つなぎ先', '自動の仕事', '仕事の説明', '詳しい設定'])
  })
})

describe('仕事の進め方・会社の暦', () => {
  it('a manager sees no company settings and may change membership only in the departments the server allows', async () => {
    const calls = stubApi(managerCapabilities, (id) => ({ members: [], canEdit: id === 'd_sales' }))
    renderInCompany(<WorkSettingsPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    renderInCompany(<MembershipCard departments={departments} error={null} onRetry={() => {}} />)
    const list = await screen.findByRole('list', { name: '部署に所属する人' })
    await waitFor(() => expect(within(list).getAllByRole('button', { name: '所属する人を変える' })).toHaveLength(1))
    expect(within(list).getByText('営業部').closest('li')).toContainElement(within(list).getByRole('button', { name: '所属する人を変える' }))
    expect(calls.some((c) => c.url.endsWith('/task-settings'))).toBe(false)
  })

  it('an owner’s save sends the whole document with the answers chosen; 「どの部署で…」 is no longer asked', async () => {
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }), {
      [`PUT ${base}/task-settings`]: (call) => ({ body: ok({ ...view, settings: call.body, updatedAt: '2026-11-01T00:00:00.000Z' }) }),
    })
    renderInCompany(<WorkSettingsPage />)
    await userEvent.click(await screen.findByRole('radio', { name: /その日のうち/ }))
    const cutoff = screen.getByLabelText(/この時刻より後に届いたものは/)
    await userEvent.clear(cutoff)
    await userEvent.type(cutoff, '16:30')
    // No longer asked (2026-12-12); a company that never narrowed it is told nothing.
    expect(screen.queryByText('どの部署で、やることの一覧を使いますか？')).not.toBeInTheDocument()
    expect(screen.queryByText(/この設定は近く/)).not.toBeInTheDocument()
    // The holidays are 「会社の暦」's.
    expect(screen.queryByRole('button', { name: '休みに足す' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      ...defaultTaskSettings(),
      reply: { rule: 'same-day', sameDayCutoff: '16:30' },
    })
  })

  it('a company that narrowed the task list to some departments is told it is moving, and its choice is saved back unchanged', async () => {
    const narrowed = { ...view, settings: { ...defaultTaskSettings(), taskListDepartmentIds: ['d_sales'] } }
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }), {
      [`GET ${base}/task-settings`]: { body: ok(narrowed) },
      [`PUT ${base}/task-settings`]: (call) => ({ body: ok({ ...narrowed, settings: call.body, updatedAt: '2026-11-01T00:00:00.000Z' }) }),
    })
    renderInCompany(<WorkSettingsPage />)
    expect(await screen.findByText(/この設定は近く/)).toHaveTextContent('やることの一覧を使う部署を絞っています。この設定は近く「使う機能」と各自の「画面に出す物」に移ります。')
    await userEvent.click(screen.getByRole('radio', { name: /その日のうち/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect((calls.find((c) => c.method === 'PUT')!.body as { taskListDepartmentIds: unknown }).taskListDepartmentIds).toEqual(['d_sales'])
  })

  it('会社の暦 saves the holidays in the same document', async () => {
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }), {
      [`PUT ${base}/task-settings`]: (call) => ({ body: ok({ ...view, settings: call.body, updatedAt: '2026-11-01T00:00:00.000Z' }) }),
    })
    renderInCompany(<CalendarSettingsPage />)
    await userEvent.type(await screen.findByLabelText('日付'), '2026-12-29')
    await userEvent.type(screen.getByLabelText(/名前/), '年末')
    await userEvent.click(screen.getByRole('button', { name: '休みに足す' }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ ...defaultTaskSettings(), companyHolidays: [{ date: '2026-12-29', name: '年末' }] })
  })

  it('会社の暦: 「足すものはない」 marks the holidays checked (「最初にやること」 6), and saving the holidays does too', async () => {
    const home = homeOf(quietOverview)
    const unchecked = { ...home, setup: { ...home.setup!, done: 5, steps: home.setup!.steps.map((st) => (st.id === 'holidays' ? { ...st, done: false } : st)) } }
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }), {
      [`GET ${base}/home`]: { body: ok(unchecked) },
      [`PUT ${base}/home/holidays-checked`]: { body: ok(home) },
    })
    renderInCompany(<CalendarSettingsPage />)
    await userEvent.click(await screen.findByRole('button', { name: '足すものはない' }))
    expect(await screen.findByText('会社の休みは確かめてあります')).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/home/holidays-checked')).map((c) => c.body)).toEqual([{ checked: true }])
  })

  it('a daily limit outside the allowed range cannot be saved', async () => {
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }))
    renderInCompany(<WorkSettingsPage />)
    await userEvent.click(await screen.findByRole('radio', { name: /進めさせる/ }))
    const limit = screen.getByLabelText('1人につき、1日に何回まで進めますか？')
    await userEvent.clear(limit)
    await userEvent.type(limit, '0')
    expect(screen.getByText('入力を直してから保存してください')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('不在・代わりの人: only where the server allows, for that member, and the delegate’s blind spots are told', async () => {
    const tanaka = { userId: 'u_member', name: '田中 太郎', email: 'tanaka@example.com' }
    const suzuki = { userId: 'u_admin', name: '鈴木 一郎', email: 'suzuki@example.com' }
    const absences: MemberAbsencesView = { userId: 'u_member', absences: [], canEdit: true, covering: [], today: '2026-11-02' }
    const created: AbsenceCreated = {
      absence: { id: 'ab1', userId: 'u_member', from: '2026-11-02', until: '2026-11-06', delegateId: 'u_owner', delegateName: '佐藤 花子', active: true, setBy: 'u_member', setAt: '2026-11-01T00:00:00.000Z' },
      delegateCannotRead: 2,
    }
    const calls = stubApi(managerCapabilities, (id) => ({ members: id === 'd_sales' ? [tanaka] : [suzuki], canEdit: id === 'd_sales' }), {
      [`GET ${base}/absences?userId=u_member`]: { body: ok(absences) },
      [`POST ${base}/absences`]: { status: 201, body: ok(created) },
    })
    renderInCompany(<MembershipCard departments={departments} error={null} onRetry={() => {}} />)
    const list = await screen.findByRole('list', { name: '部署に所属する人' })
    await waitFor(() => expect(within(list).getAllByRole('button', { name: /不在・代わりの人/ })).toHaveLength(1))
    expect(within(list).queryByRole('button', { name: '鈴木 一郎さんの不在・代わりの人' })).not.toBeInTheDocument()

    await userEvent.click(within(list).getByRole('button', { name: '田中 太郎さんの不在・代わりの人' }))
    const dialog = await screen.findByRole('dialog')
    await within(dialog).findByText('これからの不在は、まだありません。')
    expect(within(dialog).queryByRole('option', { name: '田中 太郎' })).not.toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('終わりの日'), '2026-11-06')
    await userEvent.selectOptions(within(dialog).getByLabelText('代わりの人'), 'u_owner')
    await userEvent.click(within(dialog).getByRole('button', { name: '追加' }))

    expect(await within(dialog).findByText('代わりの人が見られないものが 2 件あります。部署の管理役に知らせました。')).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ userId: 'u_member', from: '2026-11-02', until: '2026-11-06', delegateId: 'u_owner' })
  })

  it('taking someone out of a department where only its people edit: an outdated app is explained, and an owner can still save', async () => {
    const tanaka = { userId: 'u_member', name: '田中 太郎', email: 'tanaka@example.com' }
    const outdated = {
      error: 'outdated',
      code: 'OUTDATED_CLIENTS',
      canForce: true,
      members: [{ userId: 'u_member', name: '田中 太郎', email: 'tanaka@example.com', role: 'member', clientVersion: null, version: '不明', lastSeenAt: null }],
    }
    const calls = stubApi(ownerCapabilities, (id) => ({ members: id === 'd_sales' ? [tanaka] : [], canEdit: true }), {
      [`PUT ${base}/departments/d_sales/members`]: (call) =>
        (call.body as { force?: boolean }).force === true ? { body: ok({ members: [], canEdit: true }) } : { status: 409, body: outdated },
    })
    // Opened by itself, as right after the department was created.
    renderInCompany(<MembershipCard departments={departments} error={null} onRetry={() => {}} openFor="d_sales" onOpened={() => {}} />)
    const dialog = await screen.findByRole('dialog', { name: '「営業部」に所属する人' })
    expect(within(dialog).getByText(/新しく作った部署では、所属する人だけがその部署のフォルダを編集できます/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('option', { name: /田中 太郎/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))

    const warning = await screen.findByRole('dialog', { name: 'アプリの更新が必要なメンバーがいます' })
    expect(within(warning).getByText(/所属から外すと、その部署のフォルダに変更を送れなくなり/)).toBeInTheDocument()
    expect(within(warning).getByText(/田中 太郎/)).toBeInTheDocument()
    await userEvent.click(within(warning).getByRole('button', { name: 'それでも保存する' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
      { userIds: [] },
      { userIds: [], force: true },
    ]))
  })
})

// 「記録とやることの一覧を使う」 (records.md "Off per company"): the per-company records switch at the top
// of 仕事の進め方, owners and admins only; off asks first, and every card below says it needs records.
describe('仕事の進め方: the records switch', () => {
  const adminCapabilities: Capabilities = { role: 'admin', managedDepartmentIds: [], canViewAgentEvents: true }
  const recordsRoutes = (enabled: boolean) => ({
    [`GET ${base}/records/settings`]: { body: ok({ enabled, updatedAt: null }) },
    [`PUT ${base}/records/settings`]: (call: Call) => ({ body: ok({ enabled: (call.body as { enabled: boolean }).enabled, updatedAt: '2026-11-03T00:00:00.000Z' }) }),
  })
  const NOTE = '記録をオンにすると使えます'

  it('shows the state and turns it on at once; the cards stop saying they need records', async () => {
    const calls = stubApi(adminCapabilities, () => ({ members: [], canEdit: true }), recordsRoutes(false))
    renderInCompany(<WorkSettingsPage />)
    const toggle = await screen.findByRole('switch', { name: '記録とやることの一覧を使う' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('オフ（使っていません）')).toBeInTheDocument()
    // Every card of 仕事の進め方 works on records (チームの進め方 off: no 引き受け card); they say so and stay editable.
    expect(await screen.findAllByText(NOTE)).toHaveLength(6)
    expect(screen.getByRole('radio', { name: /その日のうち/ })).toBeEnabled()

    await userEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/records/settings')).map((c) => c.body)).toEqual([{ enabled: true }])
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
  })

  it('turning it off asks first (records are kept); cancelling sends nothing', async () => {
    const calls = stubApi(ownerCapabilities, () => ({ members: [], canEdit: true }), recordsRoutes(true))
    renderInCompany(<WorkSettingsPage />)
    const toggle = await screen.findByRole('switch', { name: '記録とやることの一覧を使う' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument()
    const puts = () => calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/records/settings'))

    await userEvent.click(toggle)
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('オフにすると、アプリからやることなどが見えなくなります。記録は消えません。')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(puts()).toEqual([])
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    await userEvent.click(toggle)
    dialog = await screen.findByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'オフにする' }))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(puts().map((c) => c.body)).toEqual([{ enabled: false }])
    expect((await screen.findAllByText(NOTE)).length).toBeGreaterThan(0)
  })

  it('a department manager never reads or changes it', async () => {
    const calls = stubApi(managerCapabilities, () => ({ members: [], canEdit: true }), recordsRoutes(false))
    renderInCompany(<WorkSettingsPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(calls.some((c) => c.url.endsWith('/records/settings'))).toBe(false)
  })
})
