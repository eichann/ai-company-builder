// Safety nets around rule changes: rules whose folder disappeared (orphanedScopes).
import type { ReactNode } from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import OverviewPage from '@/app/companies/[id]/page'
import { PermissionsView as PermissionsPage } from '@/components/folders/permissions-view'
import type { OrphanedScope, PermissionScope } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import {
  COMPANY_ID,
  effectiveAt,
  ok,
  ownerCapabilities,
  permissionScopes,
  homeOf, quietOverview,
} from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/${COMPANY_ID}`,
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const orphan: OrphanedScope = {
  scopeId: 's_old',
  path: '営業部/旧契約書',
  kind: 'folder',
  departmentId: null,
  rules: [
    { id: 'r_old_everyone', subjectType: 'everyone', subjectId: null, subjectLabel: '全員', canRead: true, canWrite: false },
    { id: 'r_old_tanaka', subjectType: 'user', subjectId: 'u_member', subjectLabel: '田中 太郎', canRead: true, canWrite: true },
  ],
  summary: 'everyone-r',
  since: '2026-10-21T00:00:00.000Z',
}

const orphanScope: PermissionScope = {
  id: orphan.scopeId,
  path: orphan.path,
  kind: 'folder',
  departmentId: null,
  repoId: null,
  inherited: false,
  rules: orphan.rules,
  effectiveSummary: 'everyone-r',
  inheritedFrom: null,
}

async function treeRow(name: string): Promise<HTMLElement> {
  const tree = await screen.findByRole('tree')
  const row = within(tree).getAllByRole('button').find((b) => b.hasAttribute('data-tree-row') && b.textContent?.startsWith(name))
  if (!row) throw new Error(`no tree row ${name}`)
  return row
}

function permissionRoutes(caps = ownerCapabilities, extra: { orphanedScopes?: OrphanedScope[]; scopes?: PermissionScope[] } = {}) {
  return {
    ...companyRoutes(caps),
    [`GET ${base}/permissions`]: { body: ok({ scopes: extra.scopes ?? permissionScopes, orphanedScopes: extra.orphanedScopes ?? [] }) },
    [`GET ${base}/permissions/effective?path=`]: { body: ok(effectiveAt('', '', ['u_member'])) },
    [`GET ${base}/permissions/effective?path=営業部`]: { body: ok(effectiveAt('営業部', '', ['u_member'])) },
    [`GET ${base}/permissions/effective?path=営業部/契約書`]: { body: ok(effectiveAt('営業部/契約書', '営業部/契約書', ['u_member'])) },
    [`GET ${base}/permissions/effective?path=営業部/旧契約書`]: { body: ok(effectiveAt('営業部/旧契約書', '営業部/旧契約書', ['u_member'])) },
  }
}

describe('rules whose folder is missing (orphanedScopes)', () => {
  const title = 'ルールが付いているフォルダが見つかりません（名前の変更・削除の可能性）'

  it('権限: warns, marks the tree row, and moves the rules to a picked folder', async () => {
    const success = vi.spyOn(toast, 'success')
    const { calls } = mockApi({
      ...permissionRoutes(ownerCapabilities, { orphanedScopes: [orphan], scopes: [...permissionScopes, orphanScope] }),
      [`GET ${base}/permissions/folders?path=営業部`]: {
        body: ok({
          path: '営業部',
          folders: [
            { name: '契約書', path: '営業部/契約書', scopeId: 's_sales_contracts', hasRules: true },
            { name: '契約書2026', path: '営業部/契約書2026', scopeId: null, hasRules: false },
          ],
        }),
      },
      [`POST ${base}/permissions/scopes/s_old/move`]: { body: ok({ moved: 2, toPath: '営業部/契約書2026', scopeId: 's_new' }) },
    })
    renderInCompany(<PermissionsPage />)
    const card = await screen.findByRole('region', { name: title })
    expect(within(card).getByText('営業部/旧契約書')).toBeInTheDocument()
    expect(within(card).getByText(/編集できる人：指定した人だけ（田中 太郎）/)).toBeInTheDocument()
    expect(within(await treeRow('旧契約書')).getByText('見つかりません')).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: '新しい場所に移す' }))
    const dialog = await screen.findByRole('dialog', { name: '新しい場所に移す' })
    const options = await within(dialog).findAllByRole('option')
    expect(options[0]).toBeDisabled() // already has rules
    expect(within(dialog).getByRole('button', { name: 'ここに移す' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('option', { name: /契約書2026/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'ここに移す' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body])).toEqual([
        [`${base}/permissions/scopes/s_old/move`, { toPath: '営業部/契約書2026' }],
      ])
    )
    await waitFor(() => expect(success).toHaveBeenCalledWith('ルールを「営業部/契約書2026」に移しました'))
  })

  it('権限: the move dialog goes up when the old parent is gone too', async () => {
    const gone: OrphanedScope = { ...orphan, scopeId: 's_gone', path: '旧部署/資料' }
    mockApi({
      ...permissionRoutes(ownerCapabilities, { orphanedScopes: [gone] }),
      [`GET ${base}/permissions/folders?path=旧部署`]: { status: 404, body: { error: 'Folder not found in the company repository' } },
      [`GET ${base}/permissions/folders?path=`]: {
        body: ok({ path: '', folders: [{ name: '営業部', path: '営業部', scopeId: 's_sales', hasRules: false }] }),
      },
    })
    renderInCompany(<PermissionsPage />)
    const card = await screen.findByRole('region', { name: title })
    await userEvent.click(within(card).getByRole('button', { name: '新しい場所に移す' }))
    const dialog = await screen.findByRole('dialog', { name: '新しい場所に移す' })
    expect(await within(dialog).findByRole('option', { name: /営業部/ })).toBeEnabled()
    expect(within(dialog).getByText('会社のフォルダ全体')).toBeInTheDocument()
  })

  it('権限: ルールを削除 asks first, then removes the rules', async () => {
    const { calls } = mockApi({
      ...permissionRoutes(ownerCapabilities, { orphanedScopes: [orphan] }),
      [`DELETE ${base}/permissions/scopes/s_old/rules`]: { body: ok({ removed: 2 }) },
    })
    renderInCompany(<PermissionsPage />)
    const card = await screen.findByRole('region', { name: title })
    await userEvent.click(within(card).getByRole('button', { name: 'ルールを削除' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'ルールを削除しますか？' })
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await userEvent.click(within(dialog).getByRole('button', { name: 'ルールを削除' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([`${base}/permissions/scopes/s_old/rules`]))
  })

  it('権限: no card when nothing is missing (or the server is older)', async () => {
    mockApi({ ...companyRoutes(), [`GET ${base}/permissions`]: { body: ok({ scopes: permissionScopes }) }, [`GET ${base}/permissions/effective?path=`]: { body: ok(effectiveAt('', '', [])) } })
    renderInCompany(<PermissionsPage />)
    expect(await screen.findByText('会社全体の基本ルール')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: title })).not.toBeInTheDocument()
  })

  it('ホーム: lists them under 対応が必要なこと with a link to フォルダ', async () => {
    mockApi({
      ...companyRoutes(),
      [`GET ${base}/home`]: {
        body: ok(homeOf({
          ...quietOverview,
          attention: {
            ...quietOverview.attention,
            orphanedScopes: [{ scopeId: 's_old', path: '営業部/旧契約書', kind: 'folder', ruleCount: 2, summary: 'everyone-r', since: '2026-10-21T00:00:00.000Z' }],
          },
        })),
      },
    })
    renderInCompany(<OverviewPage />)
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(screen.getByText(/対応が必要なこと/)).toHaveTextContent('1件')
    expect(screen.getByText('営業部/旧契約書')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /フォルダの画面で対応する/ })).toHaveAttribute('href', `/companies/${COMPANY_ID}/folders`)
  })
})
