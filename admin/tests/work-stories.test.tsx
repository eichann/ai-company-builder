// 仕事の説明 (admin console): the list of those handed over, as the server answers it for the signed-in person. Names,
// who told it, dates, version and reply date; no picture or contents, only where to open one.
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import Route from '@/app/companies/[id]/work-stories/page'
import { WORK_STORIES_INTRO } from '@/components/work-stories/work-stories-page'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok } from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/companies/co_123/work-stories',
  useSearchParams: () => new URLSearchParams(),
}))

const line = { id: 'work_story-1', title: '受注の手配', speaker: 'u_member', version: 2, handedAt: '2027-01-05T03:00:00.000Z', due: '2027-01-20' }
const routes = (stories: unknown[]) => ({ ...companyRoutes(), [`GET ${base}/work-stories`]: { body: ok({ stories }) } })

describe('仕事の説明', () => {
  it('lists each story with who told it by name, and says where to open it', async () => {
    mockApi(routes([line, { ...line, id: 'work_story-2', title: '月末の締め', speaker: 'u_gone', due: null }]))
    renderInCompany(<Route />)
    const table = await screen.findByRole('table', { name: '仕事の説明' })
    expect(await within(table).findByText('田中 太郎')).toBeInTheDocument()
    expect(within(table).getByRole('row', { name: /受注の手配/ })).toHaveTextContent('2027/1/52版目2027/1/20')
    expect(within(table).getByRole('row', { name: /月末の締め/ })).toHaveTextContent('会社にいない人2027/1/52版目—')
    expect(screen.getByText(WORK_STORIES_INTRO)).toBeInTheDocument()
  })

  it('says there is none yet when the server answers none', async () => {
    mockApi(routes([]))
    renderInCompany(<Route />)
    expect(await screen.findByText('あなたが見られる、渡された仕事の説明はまだありません')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})
