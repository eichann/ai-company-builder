// A setting is offered only where what it turns on can be used: neither the app nor the phone page has a place to press a
// batch of money changes yet (server/src/services/approval-batches.ts), so a business does not offer to turn it on.
import { screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { BusinessDetailPage } from '@/components/business/business-pages'
import type { PluginListItem } from '@/lib/api'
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
const batches = { pluginId: 'sales', fields: [{ field: 'amount', label: '金額', typeLabel: '案件', setting: null, updatedAt: null, updatedBy: null }] }

type Reply = { status?: number; body: unknown }
function stub() {
  const all: Record<string, Reply> = {
    ...companyRoutes(ownerCapabilities),
    [`GET ${base}/plugins`]: { body: ok({ plugins: [item] }) },
    [`GET ${base}/plugins/sales`]: { body: ok({ plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
    [`GET ${base}/plugins/sales/roles`]: { body: ok({ pluginId: 'sales', label: '法人営業', roles: [], overrides: [], history: [] }) },
    [`GET ${base}/plugins/sales/money-batches`]: { body: ok(batches) },
    [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [] }) },
  }
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url: decodeURIComponent(String(input)), headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = all[`${call.method} ${call.url}`]
    const reply = route ?? { status: 404, body: { error: `no fixture for ${call.method} ${call.url}` } }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

it('the tab with who may approve does not offer 「金額をまとめて承認する」, nor read its setting', async () => {
  const calls = stub()
  renderInCompany(<BusinessDetailPage pluginId="sales" />)
  await waitFor(() => expect(calls.some((c) => c.url === `${base}/plugins/sales/roles`)).toBe(true))
  expect(screen.queryByText(/金額をまとめて/)).toBeNull()
  expect(calls.filter((c) => c.url.includes('/money-batches'))).toEqual([])
})
