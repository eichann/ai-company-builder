// 使えなくなった版（棚に無い版）を選んだままの業務は、保存すると使える版が送られる（12/20：法人営業 0.4.1 → 0.4.3 が保存できなかった）。
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BusinessDetailPage } from '@/components/business/business-pages'
import type { PluginListItem } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

const nav = vi.hoisted(() => ({ search: 'tab=settings' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => '/companies/co_123/business/sales', useSearchParams: () => new URLSearchParams(nav.search) }))
afterEach(() => { vi.restoreAllMocks() })

const usable = { id: 'sales', label: '法人営業', version: '0.4.3', kind: 'official', role: 'business', description: null, service: '', host: '', scopes: [], operationScopes: {}, types: ['deal'], operations: [], fingerprint: 'f', stopped: false, connector: null } as PluginListItem['versions'][number]
const item: PluginListItem = {
  id: 'sales',
  versions: [usable],
  install: { version: '0.4.1', enabled: true, keyId: null, mappingVersion: 0, connectionId: 'c', accountId: null, managedSince: null, updatedAt: '2026-12-11T00:00:00.000Z', updatedBy: 'u_owner', problem: 'not-on-shelf' },
}

describe('使う版', () => {
  it('使えなくなった版のままでも、［保存］で使える新しい版が送られる', async () => {
    const calls: Call[] = []
    const routes: Record<string, unknown> = {
      ...companyRoutes(ownerCapabilities),
      [`GET ${base}/plugins`]: { body: ok({ plugins: [item] }) },
      [`GET ${base}/plugins/sales`]: { body: ok({ plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
      [`GET ${base}/plugins/sales/roles`]: { body: ok({ pluginId: 'sales', label: '法人営業', roles: [], overrides: [], history: [] }) },
      [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [] }) },
      [`GET ${base}/plugins/sales/audience`]: { body: ok({ chosen: true, revision: 1, subjects: [], records: 0, cannotReadFolder: [] }) },
      [`PUT ${base}/plugins/sales`]: { body: ok({ plugin: { ...item, install: { ...item.install!, version: '0.4.3', problem: null } } }) },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = { method: init?.method ?? 'GET', url: decodeURIComponent(String(input)), headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
      calls.push(call)
      const r = routes[`${call.method} ${call.url}`] as { status?: number; body: unknown } | undefined
      return new Response(JSON.stringify(r ? r.body : { error: 'no fixture' }), { status: r ? (r.status ?? 200) : 404, headers: { 'Content-Type': 'application/json' } })
    }))
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    await userEvent.click(await screen.findByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `${base}/plugins/sales`)).toBe(true))
    const put = calls.find((c) => c.method === 'PUT' && c.url === `${base}/plugins/sales`)!
    expect(JSON.stringify(put.body)).toContain('0.4.3')
    expect(JSON.stringify(put.body)).not.toContain('0.4.1')
  })
})
