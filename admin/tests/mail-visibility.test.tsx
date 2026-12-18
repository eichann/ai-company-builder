// 「送ったメールを見られる人」 (owner decision 2026-12-13; outbound-mail.md "Who reads a sent mail"): owners and admins
// choose; narrowing is saved at once, widening only after 「これまでに送ったメールも、案件のメンバーに見えるようになります」
// is confirmed (sent with confirmWiden), and a department manager never loads or changes it.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import MailVisibilityPage from '@/app/companies/[id]/advanced/mail/page'
import type { MailVisibilityView } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/advanced/mail`,
  useSearchParams: () => new URLSearchParams(),
}))

const at = (level: MailVisibilityView['level']): MailVisibilityView => ({ level, updatedAt: '2026-12-13T01:00:00.000Z', updatedByName: '佐藤 花子' })

describe('送ったメールを見られる人', () => {
  it('starts at 当事者だけ（チームには送ったことだけ）; narrowing to 当事者だけ is saved at once, without confirmWiden', async () => {
    const { calls } = mockApi({
      ...companyRoutes(ownerCapabilities),
      [`GET ${base}/mail-visibility`]: { body: ok({ level: 'parties_notice', updatedAt: null, updatedByName: null }) },
      [`PUT ${base}/mail-visibility`]: { body: ok(at('parties')) },
    })
    renderInCompany(<MailVisibilityPage />)
    expect(await screen.findByRole('radio', { name: /当事者だけ（チームには送ったことだけ）/ })).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('radio', { name: /^当事者だけ\s*送った人/ }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ level: 'parties' }]))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('widening asks first: キャンセル changes nothing; 広げる sends confirmWiden', async () => {
    const { calls } = mockApi({
      ...companyRoutes(ownerCapabilities),
      [`GET ${base}/mail-visibility`]: { body: ok(at('parties')) },
      [`PUT ${base}/mail-visibility`]: { body: ok(at('place')) },
    })
    renderInCompany(<MailVisibilityPage />)
    await userEvent.click(await screen.findByRole('radio', { name: /案件のメンバー全員/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('これまでに送ったメールも、案件のメンバーに見えるようになります')
    await userEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
    await userEvent.click(screen.getByRole('radio', { name: /案件のメンバー全員/ }))
    await userEvent.click(await screen.findByRole('button', { name: '広げる' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ level: 'place', confirmWiden: true }]))
    await waitFor(() => expect(screen.getByRole('radio', { name: /案件のメンバー全員/ })).toHaveAttribute('aria-checked', 'true'))
  })

  it('is for owners and admins only: a department manager sees the lock, and nothing is loaded', async () => {
    const { calls } = mockApi({ ...companyRoutes(managerCapabilities) })
    renderInCompany(<MailVisibilityPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes('/mail-visibility'))).toBe(false)
  })
})
