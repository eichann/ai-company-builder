// 「気づきの数」 (notifications.md "気づき", design §8, D9): owners and admins see per-kind day totals as the server
// answers them (days and kinds with 5 members or more), with the rule said on the page; a department manager never
// loads them.
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import InsightCountsPage from '@/app/companies/[id]/advanced/info/insights/page'
import type { InsightCountsAnswer } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/info/insights`,
  useSearchParams: () => new URLSearchParams(),
}))

const answer: InsightCountsAnswer = {
  from: '2026-11-02',
  to: '2026-11-29',
  minMembers: 5,
  rows: [{ day: '2026-11-09', kind: 'asked_not_accepted', surfaced: 7, acted: 5, snoozed: null, dismissed: null, checked: 6 }],
}

describe('気づきの数', () => {
  it('shows each day and kind with its totals (確認した apart from 要らない) in plain words, a figure under 5 members as 「5人未満」, and says the rule', async () => {
    mockApi({ ...companyRoutes(ownerCapabilities), [`GET ${base}/insight-counts`]: { body: ok(answer) } })
    renderInCompany(<InsightCountsPage />)
    const table = await screen.findByRole('table', { name: '気づきの数' })
    const row = within(table).getByRole('row', { name: /11\/9/ })
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['11/9', '頼んだことが引き受けられていない', '7', '5', '5人未満', '5人未満', '6'])
    // 確認した is its own column, apart from 要らない (not negative feedback).
    expect(within(table).getByRole('columnheader', { name: '確認した' })).toBeInTheDocument()
    expect(screen.getByText(/5人以上の分が集まったときだけ出します/)).toBeInTheDocument()
  })

  it('nothing to show yet: says from when numbers appear', async () => {
    mockApi({ ...companyRoutes(ownerCapabilities), [`GET ${base}/insight-counts`]: { body: ok({ ...answer, rows: [] }) } })
    renderInCompany(<InsightCountsPage />)
    expect(await screen.findByText('まだ出せる数はありません')).toBeInTheDocument()
  })

  it('is for owners and admins only: a department manager sees the lock, and nothing is loaded', async () => {
    const { calls } = mockApi({ ...companyRoutes(managerCapabilities) })
    renderInCompany(<InsightCountsPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes('/insight-counts'))).toBe(false)
  })
})
