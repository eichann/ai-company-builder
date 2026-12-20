// 「金額をまとめて承認する」 of a business (owner 2026-12-17・12-20): the threshold is whole yen typed by a person, the window
// a day or a week, saved per money field; back to one by one is one press; a business without a money field shows nothing.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BusinessDetailPage } from '@/components/business/business-pages'
import { yenTyped } from '@/components/business/money-batches'
import type { PluginListItem, PluginMoneyBatchesView } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/companies/co_123/business/sales', useSearchParams: () => new URLSearchParams('tab=roles') }))
afterEach(() => { vi.restoreAllMocks() })

const item: PluginListItem = {
  id: 'sales',
  versions: [{ id: 'sales', label: '法人営業', version: '1.0.0', kind: 'official', role: 'business', description: null, service: '', host: '', scopes: [], operationScopes: {}, types: ['deal'], operations: [], fingerprint: 'f', stopped: false, connector: null }],
  install: { version: '1.0.0', enabled: true, keyId: null, mappingVersion: 0, connectionId: 'c', accountId: null, managedSince: null, updatedAt: '2026-12-11T00:00:00.000Z', updatedBy: 'u_owner', problem: null },
}
const field = (setting: PluginMoneyBatchesView['fields'][number]['setting']): PluginMoneyBatchesView => ({
  pluginId: 'sales', fields: [{ field: 'amount', label: '金額', typeLabel: '案件', setting, updatedAt: setting ? '2026-12-20T00:00:00.000Z' : null, updatedBy: setting ? 'u_owner' : null }],
})

type Reply = { status?: number; body: unknown }
function stub(batches: PluginMoneyBatchesView, put?: (call: Call) => Reply) {
  const all: Record<string, Reply | ((call: Call) => Reply)> = {
    ...companyRoutes(ownerCapabilities),
    [`GET ${base}/plugins`]: { body: ok({ plugins: [item] }) },
    [`GET ${base}/plugins/sales`]: { body: ok({ plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
    [`GET ${base}/plugins/sales/roles`]: { body: ok({ pluginId: 'sales', label: '法人営業', roles: [], overrides: [], history: [] }) },
    [`GET ${base}/plugins/sales/money-batches`]: { body: ok(batches) },
    [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [] }) },
    ...(put ? { [`PUT ${base}/plugins/sales/money-batches/amount`]: put } : {}),
  }
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url: decodeURIComponent(String(input)), headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = all[`${call.method} ${call.url}`]
    const reply = !route ? { status: 404, body: { error: `no fixture for ${call.method} ${call.url}` } } : typeof route === 'function' ? route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}
const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')

describe('金額をまとめて承認する', () => {
  it('入れた金額（円の整数）と単位で保存し、いまの設定を言う', async () => {
    const calls = stub(field(null), (c) => ({ body: ok(field(c.body as { thresholdYen: number; window: 'day' | 'week' })) }))
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const section = await screen.findByRole('region', { name: '金額をまとめて承認する' })
    expect(within(section).getByText('いまは1件ずつ承認します。')).toBeInTheDocument()
    await userEvent.type(within(section).getByLabelText('この金額より小さい変更をまとめる'), '１,０００,０００')
    await userEvent.selectOptions(within(section).getByLabelText('まとめる単位'), 'week')
    await userEvent.click(within(section).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(puts(calls)).toHaveLength(1))
    expect(puts(calls)[0].body).toEqual({ thresholdYen: 1000000, window: 'week' })
    expect(await within(section).findByText('いまは 1,000,000円より小さい変更を、1週間ごと（月曜から）にまとめて承認します。')).toBeInTheDocument()
  })

  it('数字でない金額では保存できず、1件ずつに戻すのは1回押すだけ', async () => {
    const calls = stub(field({ thresholdYen: 500000, window: 'day' }), () => ({ body: ok(field(null)) }))
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const section = await screen.findByRole('region', { name: '金額をまとめて承認する' })
    const input = within(section).getByLabelText('この金額より小さい変更をまとめる')
    await userEvent.clear(input)
    await userEvent.type(input, '50万円')
    expect(within(section).getByRole('alert')).toHaveTextContent('数字で入れてください')
    expect(within(section).getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.click(within(section).getByRole('button', { name: '1件ずつ承認に戻す' }))
    await waitFor(() => expect(puts(calls)).toHaveLength(1))
    expect(puts(calls)[0].body).toEqual({ setting: null })
  })

  it('金額の欄のない業務では、何も出さない', async () => {
    stub({ pluginId: 'sales', fields: [] })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    await screen.findByRole('link', { name: '役割' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '金額をまとめて承認する' })).not.toBeInTheDocument())
  })

  it('人の入れた金額は、数字・カンマ・全角・末尾の円だけを円の整数として読む', () => {
    expect(yenTyped('1,000,000円')).toBe(1000000)
    expect(yenTyped('１０００')).toBe(1000)
    for (const bad of ['', '0', '1.5', '30万', '-1', '1e6']) expect(yenTyped(bad)).toBe(null)
  })
})
