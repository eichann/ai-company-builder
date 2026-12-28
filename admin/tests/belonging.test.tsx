// 所属 (design 「左レールと記録のオンオフ」 4-3): without the app's department bar, 所属 is the one clue to whose department
// Skills and AI instructions reach a member. Owners and admins are told who belongs to no department — on the home and the
// departments page — and can put them in at once or keep them as they are (「このままでよい」, kept by the server); the
// members table shows each member's 所属. Putting someone in changes only that person in each department's list.
// And a new company picks its 「最初の形」, sent as the 「画面に出す物」 最初の値.
import type { ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import NewCompanyPage from '@/app/companies/new/page'
import DepartmentsPage from '@/app/companies/[id]/departments/page'
import MembersPage from '@/app/companies/[id]/members/page'
import OverviewPage from '@/app/companies/[id]/page'
import { AuthProvider } from '@/lib/auth-context'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { company, homeOf, managerCapabilities, ok, quietOverview } from './fixtures'
import { mockApi, type Call } from './mock-api'

const push = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/companies/co_123',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, decodeURIComponent(c.url), c.body])

/** 田中 (u_member) belongs nowhere; 鈴木 (u_admin) is in 営業部. */
function world(over: Record<string, unknown> = {}) {
  let without = ['u_member']
  let sales = [{ userId: 'u_admin', name: '鈴木 一郎', email: 'suzuki@example.com' }]
  const memberships = () => ({
    body: ok({
      members: [
        { userId: 'u_owner', departmentIds: [] },
        { userId: 'u_admin', departmentIds: ['d_sales'] },
        { userId: 'u_member', departmentIds: sales.some((m) => m.userId === 'u_member') ? ['d_sales'] : [] },
      ],
      withoutDepartment: without,
    }),
  })
  return mockApi({
    ...companyRoutes(),
    [`GET ${base}/department-memberships`]: memberships,
    [`GET ${base}/departments/d_sales/members`]: () => ({ body: ok({ members: sales, canEdit: true }) }),
    [`GET ${base}/departments/d_dev/members`]: { body: ok({ members: [], canEdit: true }) },
    [`GET ${base}/departments/d_hr/members`]: { body: ok({ members: [], canEdit: true }) },
    [`PUT ${base}/department-memberships/u_member`]: () => {
      sales = [...sales, { userId: 'u_member', name: '田中 太郎', email: 'tanaka@example.com' }]
      without = []
      return { body: ok({ userId: 'u_member', departmentIds: ['d_sales'] }) }
    },
    [`PUT ${base}/home/without-department`]: () => {
      without = []
      return { body: ok(homeOf(quietOverview)) }
    },
    // From 「部署」: the same mark, answered with that page's list (not the whole home).
    [`PUT ${base}/without-department-ok`]: () => {
      without = []
      return memberships()
    },
    ...over,
  })
}

describe('所属のない人 on the departments page', () => {
  it('names them for an owner; 「このままでよい」 is sent for that person and the notice goes', async () => {
    const { calls } = world()
    renderInCompany(<DepartmentsPage />)
    const list = await screen.findByRole('list', { name: '部署に所属していない人' })
    expect(within(list).getByText('田中 太郎')).toBeInTheDocument()
    await userEvent.click(within(list).getByRole('button', { name: 'このままでよい' }))
    await waitFor(() => expect(screen.queryByRole('list', { name: '部署に所属していない人' })).not.toBeInTheDocument())
    expect(writes(calls)).toEqual([['PUT', `${base}/without-department-ok`, { userId: 'u_member' }]])
  })

  it('「部署に入れる」 adds only that person to the department chosen, keeping who was there', async () => {
    const { calls } = world()
    renderInCompany(<DepartmentsPage />)
    const list = await screen.findByRole('list', { name: '部署に所属していない人' })
    await userEvent.click(within(list).getByRole('button', { name: '部署に入れる' }))
    const dialog = await screen.findByRole('dialog', { name: '田中 太郎さんの所属' })
    expect(dialog).toHaveTextContent('部署あてに届いた連絡の受け持ちにもなります')
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /営業部/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('list', { name: '部署に所属していない人' })).not.toBeInTheDocument())
    expect(writes(calls)).toEqual([['PUT', `${base}/department-memberships/u_member`, { add: ['d_sales'], remove: [] }]])
  })

  it('a department manager is not asked (the list is the owners\' and admins\')', async () => {
    mockApi({ ...companyRoutes(managerCapabilities), [`GET ${base}/department-memberships`]: { body: ok({ members: [], withoutDepartment: ['u_member'] }) } })
    renderInCompany(<DepartmentsPage />)
    await screen.findByRole('heading', { name: '部署' })
    await screen.findAllByText('営業部')
    expect(screen.queryByRole('list', { name: '部署に所属していない人' })).not.toBeInTheDocument()
  })
})

describe('所属のない人 on the home', () => {
  it('a card lists them with both choices; an older server without the list shows none', async () => {
    const { calls } = world({
      [`GET ${base}/home`]: { body: ok(homeOf(quietOverview, { attention: { ...homeOf(quietOverview).attention, withoutDepartment: [{ userId: 'u_member', name: '田中 太郎', email: null }] } })) },
    })
    const { unmount } = renderInCompany(<OverviewPage />)
    expect(await screen.findByText('部署に所属していない人がいます')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'このままでよい' }))
    await waitFor(() => expect(writes(calls)).toEqual([['PUT', `${base}/home/without-department`, { userId: 'u_member' }]]))
    unmount()

    world({ [`GET ${base}/home`]: { body: ok(homeOf(quietOverview)) } })
    renderInCompany(<OverviewPage />)
    await screen.findByRole('heading', { name: 'ホーム' })
    await waitFor(() => expect(screen.queryByText('部署に所属していない人がいます')).not.toBeInTheDocument())
  })
})

describe('the members table\'s 所属', () => {
  // Review of the admin-departments PR (P1): the dialog sends only what was changed in it; a department changed by
  // another admin after it opened is not written back as the dialog saw it (that would give back a folder's access).
  it('saving sends only the departments changed in the dialog, never the ones it merely showed', async () => {
    const { calls } = world({
      [`GET ${base}/overview`]: { body: ok(quietOverview) },
      [`GET ${base}/department-memberships`]: { body: ok({ members: [{ userId: 'u_admin', departmentIds: ['d_sales', 'd_dev'] }], withoutDepartment: [] }) },
      // Taken out of 開発部 by someone else after the dialog opened.
      [`GET ${base}/departments/d_dev/members`]: { body: ok({ members: [], canEdit: true }) },
      [`PUT ${base}/department-memberships/u_admin`]: { body: ok({ userId: 'u_admin', departmentIds: ['d_dev', 'd_hr'] }) },
    })
    renderInCompany(<MembersPage />)
    await userEvent.click(await screen.findByRole('button', { name: '鈴木 一郎さんの所属を変える' }))
    const dialog = await screen.findByRole('dialog', { name: '鈴木 一郎さんの所属' })
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /人事部/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(writes(calls)).toHaveLength(1))
    expect(writes(calls)).toEqual([['PUT', `${base}/department-memberships/u_admin`, { add: ['d_hr'], remove: [] }]])
  })

  // #1192 + this PR: a manager changes 所属 in the departments they manage; where adding is the owners' and admins'
  // (a company key or a read-restricted place through 所属), that department is greyed out with the reason.
  it('a manager may change only their departments, and cannot put someone where only owners and admins add', async () => {
    const { calls } = world({
      ...companyRoutes(managerCapabilities),
      [`GET ${base}/department-memberships`]: {
        body: ok({
          members: [{ userId: 'u_member', departmentIds: [] }],
          withoutDepartment: [],
          mayChange: [{ departmentId: 'd_sales', add: false, why: 'KEY_USERS_OWNER_ONLY' }, { departmentId: 'd_dev', add: true }],
        }),
      },
      [`PUT ${base}/department-memberships/u_member`]: { body: ok({ userId: 'u_member', departmentIds: ['d_dev'] }) },
    })
    renderInCompany(<MembersPage />)
    await userEvent.click(await screen.findByRole('button', { name: '田中 太郎さんの所属を変える' }))
    const dialog = await screen.findByRole('dialog', { name: '田中 太郎さんの所属' })
    expect(within(dialog).getByRole('checkbox', { name: /営業部/ })).toBeDisabled()
    expect(dialog).toHaveTextContent('この部署の人は会社の API キーを使えるため、人を足せるのはオーナーと管理者だけです')
    expect(within(dialog).getByRole('checkbox', { name: /人事部/ })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /開発部/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(writes(calls)).toEqual([['PUT', `${base}/department-memberships/u_member`, { add: ['d_dev'], remove: [] }]]))
  })

  it('removing someone a business\'s 対応表 names says their imported records lose the 担当者; for anyone else, nothing more', async () => {
    const install = { version: '1.0.0', enabled: true, keyId: null, mappingVersion: 1, connectionId: 'c', accountId: null, managedSince: null, updatedAt: '', updatedBy: '', problem: null, mappingPeople: [{ id: 'u_member', gone: false }] }
    world({
      [`GET ${base}/overview`]: { body: ok(quietOverview) },
      [`GET ${base}/plugins`]: { body: ok({ plugins: [{ id: 'sales', versions: [{ version: '1.0.0', label: '法人営業' }], install }] }) },
    })
    renderInCompany(<MembersPage />)
    const ask = async (name: string) => {
      await userEvent.click(await screen.findByRole('button', { name: `${name} の操作` }))
      await userEvent.click(await screen.findByRole('menuitem', { name: /会社から削除/ }))
      return screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'))
    }
    const dialog = await ask('田中 太郎')
    expect(await within(dialog).findByText(/「法人営業」の担当者の対応表に入っています/)).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: /キャンセル|やめる/ }))
    const other = await ask('鈴木 一郎')
    expect(other).not.toHaveTextContent('対応表')
  })

  it('shows each member\'s departments, and 所属なし', async () => {
    world({ [`GET ${base}/overview`]: { body: ok(quietOverview) } })
    renderInCompany(<MembersPage />)
    const admin = (await screen.findByRole('button', { name: '鈴木 一郎さんの所属を変える' }))
    expect(admin).toHaveTextContent('営業部')
    expect(screen.getByRole('button', { name: '田中 太郎さんの所属を変える' })).toHaveTextContent('所属なし')
  })
})

describe('「最初の形」 of a new company', () => {
  const me = { body: ok({ id: 'u_1', email: 'sato@example.com', name: '佐藤 花子', canCreateCompany: true }) }
  const created = { body: ok({ ...company, id: 'co_new', name: '新会社', slug: 'new' }) }

  it.each([['業務に集中', 'focus'], ['全部使う', 'all']])('%s is sent with the company, in the one request that makes it', async (label, shape) => {
    const { calls } = mockApi({ 'GET /api/me': me, 'POST /api/companies': created })
    render(<AuthProvider><NewCompanyPage /></AuthProvider>)
    await userEvent.type(await screen.findByLabelText('会社名'), '新会社')
    await userEvent.click(within(screen.getByRole('radiogroup', { name: '最初に出すメニュー' })).getByRole('radio', { name: new RegExp(label) }))
    await userEvent.click(screen.getByRole('button', { name: '会社を作成' }))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/companies/co_new'))
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/api/companies'))?.body).toMatchObject({ name: '新会社', startingShape: shape })
    expect(calls.filter((c) => c.url.includes('/record-switch-defaults'))).toEqual([])
  })

  it('starts on 業務に集中 (the design\'s sample)', async () => {
    mockApi({ 'GET /api/me': me })
    render(<AuthProvider><NewCompanyPage /></AuthProvider>)
    const group = await screen.findByRole('radiogroup', { name: '最初に出すメニュー' })
    expect(within(group).getByRole('radio', { name: /業務に集中/ })).toHaveAttribute('aria-checked', 'true')
  })
})
