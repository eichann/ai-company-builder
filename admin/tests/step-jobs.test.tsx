// 「時刻で動く手順」 (whole check 3 item 大①): an owner / admin picks the one person who runs a business's step started by
// a time; nobody chosen is said (it never runs); the screen never says it runs (acceptance is on 「定期の仕事」); taking the
// person off asks first; a refused save keeps who was shown; a failed load is said with a retry, never hidden; a paused
// job is said; an answer the screen cannot read is refused.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StepJobsSection } from '@/components/business/step-jobs'
import { pluginStepJobsSchema } from '@/lib/api-schemas'
import type { StepJobView } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { members, ok } from './fixtures'
import { mockApi } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/business/sales`,
  useSearchParams: () => new URLSearchParams(),
}))

const URL = `${base}/plugins/sales/step-jobs`
const job = (over: Partial<StepJobView> = {}): StepJobView => ({ step: 'morning', label: '朝の確かめ', responsible: null, jobId: null, state: null, ...over })
const nameOf = (id: string) => members.find((m) => m.userId === id)?.name ?? id
const show = () => renderInCompany(<StepJobsSection pluginId="sales" members={members} nameOf={nameOf} />)

describe('時刻で動く手順', () => {
  it('says nobody is chosen; the chosen person is sent; it never says the step runs', async () => {
    const { calls } = mockApi({
      ...companyRoutes(),
      [`GET ${URL}`]: { body: ok({ steps: [job()] }) },
      [`PUT ${URL}/morning`]: { body: ok(job({ responsible: 'u_member', jobId: 'job.1', state: 'active' })) },
    })
    show()
    expect(await screen.findByText(/まだ誰も選ばれていません/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'この人にする' })).toBeDisabled()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '動かす人' }), 'u_member')
    await userEvent.click(screen.getByRole('button', { name: 'この人にする' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ userId: 'u_member' }]))
    expect(await screen.findByText(/いま動かす人：田中 太郎/)).toBeInTheDocument()
    expect(screen.queryByText(/動いています|動きます。$/)).toBeNull()
  })

  it('a refused save keeps who was shown', async () => {
    mockApi({
      ...companyRoutes(),
      [`GET ${URL}`]: { body: ok({ steps: [job({ responsible: 'u_admin', jobId: 'job.1', state: 'active' })] }) },
      [`PUT ${URL}/morning`]: { status: 409, body: { success: false, error: 'その人はこの業務の記録を見られません。', code: 'NOT_IN_AUDIENCE' } },
    })
    show()
    await screen.findByText(/いま動かす人：鈴木 一郎/)
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '動かす人' }), 'u_member')
    await userEvent.click(screen.getByRole('button', { name: 'この人にする' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'この人にする' })).toBeEnabled())
    expect(screen.getByText(/いま動かす人：鈴木 一郎/)).toBeInTheDocument()
  })

  it('taking the person off asks first, and only then sends it', async () => {
    const { calls } = mockApi({
      ...companyRoutes(),
      [`GET ${URL}`]: { body: ok({ steps: [job({ responsible: 'u_member', jobId: 'job.1', state: 'paused' })] }) },
      [`DELETE ${URL}/morning`]: { body: ok({ cleared: true }) },
    })
    show()
    expect(await screen.findByText(/止まっています/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '動かす人を外す' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    await userEvent.click(within(dialog).getByRole('button', { name: '外す' }))
    await waitFor(() => expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1))
    expect(await screen.findByText(/まだ誰も選ばれていません/)).toBeInTheDocument()
  })

  it('a failed load is said with a retry; a loaded empty list shows nothing', async () => {
    mockApi({ ...companyRoutes(), [`GET ${URL}`]: { status: 500, body: { success: false, error: 'x' } } })
    const failed = show()
    expect(await screen.findByRole('alert')).toHaveTextContent('時刻で動く手順を読み込めませんでした')
    expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeInTheDocument()
    failed.unmount()
    mockApi({ ...companyRoutes(), [`GET ${URL}`]: { body: ok({ steps: [] }) } })
    show()
    await waitFor(() => expect(screen.queryByRole('region', { name: '時刻で動く手順' })).toBeNull())
    expect(screen.queryByText('時刻で動く手順')).toBeNull()
  })

  it('a row the screen cannot read refuses the answer', () => {
    expect(pluginStepJobsSchema.safeParse({ steps: [job()] }).success).toBe(true)
    expect(pluginStepJobsSchema.safeParse({ steps: [{ ...job(), state: 'running' }] }).success).toBe(false)
    expect(pluginStepJobsSchema.safeParse({ steps: [{ ...job(), responsible: 5 }] }).success).toBe(false)
  })
})
