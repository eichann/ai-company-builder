// 「見られる人」 of a business's records (plugins.md "Who sees its records"): that everyone sees them is said until
// someone chooses, letting more people see is confirmed with the server's counts before anything is saved, a person
// left out by the folder is named, another admin's change is never overwritten, and a business is not started without
// the choice.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BusinessDetailPage } from '@/components/business/business-pages'
import type { PluginAudienceView, PluginListItem } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }))
const nav = vi.hoisted(() => ({ search: '' }))
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/companies/co_123/business/sales', useSearchParams: () => new URLSearchParams(nav.search) }))
afterEach(() => { nav.search = ''; vi.restoreAllMocks() })

const item: PluginListItem = {
  id: 'sales',
  versions: [{ id: 'sales', label: '法人営業', version: '1.0.0', kind: 'official', role: 'business', description: null, service: '', host: '', scopes: [], operationScopes: {}, types: ['deal'], operations: [], fingerprint: 'f', stopped: false, connector: null }],
  install: { version: '1.0.0', enabled: true, keyId: null, mappingVersion: 0, connectionId: 'c', accountId: null, managedSince: null, updatedAt: '2026-12-11T00:00:00.000Z', updatedBy: 'u_owner', problem: null },
}
const view = (over: Partial<PluginAudienceView> = {}): PluginAudienceView => ({ chosen: false, revision: 0, subjects: [], records: 552, cannotReadFolder: [], ...over })
const none = { records: 552, gained: { userIds: [], records: 0 }, cannotReadFolder: [] }

type Reply = { status?: number; body: unknown }
function stub(routes: Record<string, Reply | ((call: Call) => Reply | Promise<Reply>)>, plugin = item) {
  const all = {
    ...companyRoutes(ownerCapabilities),
    [`GET ${base}/plugins`]: { body: ok({ plugins: [plugin] }) },
    [`GET ${base}/plugins/sales`]: { body: ok({ plugin, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
    [`GET ${base}/plugins/sales/roles`]: { body: ok({ pluginId: 'sales', label: '法人営業', roles: [], overrides: [], history: [] }) },
    [`GET ${base}/outside-work-routes`]: { body: ok({ routes: [] }) },
    [`GET ${base}/groups`]: { body: ok({ groups: [{ id: 'g1', name: '法人営業の案件', memberIds: ['u_member'], usedIn: [], createdAt: '2026-12-11T00:00:00.000Z' }] }) },
    [`GET ${base}/departments/d_sales/members`]: { body: ok({ members: [], canEdit: true }) },
    [`GET ${base}/plugins/sales/audience`]: { body: ok(view()) },
    ...routes,
  } as Record<string, Reply | ((call: Call) => Reply | Promise<Reply>)>
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? 'GET', url: decodeURIComponent(String(input)), headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = all[`${call.method} ${call.url}`]
    const reply = !route ? { status: 404, body: { error: `no fixture for ${call.method} ${call.url}` } } : typeof route === 'function' ? await route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}
const open = () => { nav.search = 'tab=people'; renderInCompany(<BusinessDetailPage pluginId="sales" />) }
const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')

describe('見られる人', () => {
  it('says everyone sees them until someone chooses, and 「全社」 can be chosen on purpose', async () => {
    const calls = stub({
      [`POST ${base}/plugins/sales/audience/preview`]: { body: ok(none) },
      [`PUT ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 1, subjects: [{ type: 'everyone', id: '' }] })) },
    })
    open()
    expect(await screen.findByText('まだ選んでいません。いまは全社に見えています。')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(puts(calls)[0]?.body).toEqual({ subjects: [{ type: 'everyone', id: '' }], revision: 0 }))
    await waitFor(() => expect(screen.queryByText(/まだ選んでいません/)).toBeNull())
  })

  it('a department, a group and a person mixed; a department nobody belongs to is said; none chosen cannot be saved', async () => {
    const calls = stub({
      [`POST ${base}/plugins/sales/audience/preview`]: { body: ok(none) },
      [`PUT ${base}/plugins/sales/audience`]: (c) => ({ body: ok(view({ chosen: true, revision: 1, subjects: (c.body as { subjects: PluginAudienceView['subjects'] }).subjects })) }),
    })
    open()
    await userEvent.click(await screen.findByRole('radio', { name: /選んだ人だけ/ }))
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    await userEvent.click(screen.getByRole('option', { name: '営業部に所属する人' }))
    expect(await screen.findByText('「営業部に所属する人」には、まだだれもいません。')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: /法人営業の案件の人/ }))
    await userEvent.click(screen.getByRole('option', { name: /田中 太郎/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(puts(calls)[0]?.body).toEqual({
      subjects: [{ type: 'department', id: 'd_sales' }, { type: 'group', id: 'g1' }, { type: 'user', id: 'u_member' }], revision: 0,
    }))
  })

  it('letting more people see is confirmed first: nothing is saved until 「広げる」', async () => {
    const calls = stub({
      [`GET ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 3, subjects: [{ type: 'group', id: 'g1' }] })) },
      [`POST ${base}/plugins/sales/audience/preview`]: { body: ok({ ...none, gained: { userIds: ['u_member'], records: 552 }, cannotReadFolder: [{ userId: 'u_member', folders: ['営業部'] }] }) },
      [`PUT ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 4, subjects: [{ type: 'everyone', id: '' }] })) },
    })
    open()
    await userEvent.click(await screen.findByRole('radio', { name: /全社/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('新しく1人が、552件を見られるようになります。')
    expect(dialog).toHaveTextContent('田中 太郎')
    expect(puts(calls)).toHaveLength(0)
    await userEvent.click(within(dialog).getByRole('button', { name: '広げる' }))
    await waitFor(() => expect(puts(calls)[0]?.body).toEqual({ subjects: [{ type: 'everyone', id: '' }], revision: 3 }))
  })

  it('what was previewed is what is saved, though the fields changed while the answer was awaited', async () => {
    let answer = () => {}
    const calls = stub({
      [`GET ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 1, subjects: [{ type: 'group', id: 'g1' }] })) },
      [`POST ${base}/plugins/sales/audience/preview`]: () => new Promise<Reply>((resolve) => { answer = () => resolve({ body: ok({ ...none, gained: { userIds: ['u_member'], records: 1 } }) }) }),
      [`PUT ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 2 })) },
    })
    open()
    await userEvent.click(await screen.findByRole('option', { name: /田中 太郎/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await userEvent.click(screen.getByRole('radio', { name: /全社/ }))
    answer()
    await userEvent.click(await screen.findByRole('button', { name: '広げる' }))
    await waitFor(() => expect(puts(calls)[0]?.body).toMatchObject({ subjects: [{ type: 'group', id: 'g1' }, { type: 'user', id: 'u_member' }] }))
  })

  it('a choice that cannot be read again after a conflict is not shown as the one in force', async () => {
    let reads = 0
    stub({
      [`GET ${base}/plugins/sales/audience`]: () => (reads++ === 0 ? { body: ok(view()) } : { status: 500, body: { error: 'x' } }),
      [`POST ${base}/plugins/sales/audience/preview`]: { body: ok(none) },
      [`PUT ${base}/plugins/sales/audience`]: { status: 409, body: { error: 'x', code: 'PLUGIN_AUDIENCE_CHANGED' } },
    })
    open()
    await userEvent.click(await screen.findByRole('button', { name: '保存' }))
    expect(await screen.findByText('読み込めませんでした')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  })

  it('the version being started decides whether the choice is asked', async () => {
    const older = { ...item.versions[0], version: '0.9.0' }
    stub({ [`GET ${base}/plugins/sales`]: { status: 500, body: { error: 'x' } } }, { ...item, versions: [older, { ...item.versions[0], types: [] }], install: null })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    expect(await screen.findByRole('button', { name: '使い始める' })).toBeEnabled()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '版' }), '0.9.0')
    expect(screen.getByRole('button', { name: '使い始める' })).toBeDisabled()
  })

  it('names who still does not see them because of the folder', async () => {
    stub({ [`GET ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 1, subjects: [{ type: 'user', id: 'u_member' }], cannotReadFolder: [{ userId: 'u_member', folders: ['営業部'] }] })) } })
    open()
    expect(await screen.findByText('田中 太郎さんは、「営業部」を見られないため、そこにある記録も見られません。')).toBeInTheDocument()
  })

  it("another admin's change in between: said in words, and their choice is shown instead", async () => {
    const error = vi.spyOn(toast, 'error')
    let stale = false
    stub({
      [`GET ${base}/plugins/sales/audience`]: () => ({ body: ok(stale ? view({ chosen: true, revision: 1, subjects: [{ type: 'group', id: 'g1' }] }) : view()) }),
      [`POST ${base}/plugins/sales/audience/preview`]: { body: ok(none) },
      [`PUT ${base}/plugins/sales/audience`]: () => { stale = true; return { status: 409, body: { error: 'x', code: 'PLUGIN_AUDIENCE_CHANGED' } } },
    })
    open()
    await userEvent.click(await screen.findByRole('button', { name: '保存' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('見られる人を保存できませんでした', { description: expect.stringContaining('ほかの人が、先に見られる人を変えました') }))
    expect(await screen.findByText('選んでいる人：法人営業の案件の人')).toBeInTheDocument()
  })

  it('a business is started only once who sees its records is chosen, and the choice is saved with it', async () => {
    const calls = stub({
      [`PUT ${base}/plugins/sales`]: { body: ok({ plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
      [`PUT ${base}/plugins/sales/audience`]: { body: ok(view({ chosen: true, revision: 1 })) },
      [`GET ${base}/plugins/sales`]: { body: ok({ plugin: { ...item, install: null }, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [], history: [], readScope: { departmentIds: [], userIds: [] } }) },
    }, { ...item, install: null })
    renderInCompany(<BusinessDetailPage pluginId="sales" />)
    const start = await screen.findByRole('button', { name: '使い始める' })
    expect(start).toBeDisabled()
    await userEvent.click(await screen.findByRole('radio', { name: /全社/ }))
    await userEvent.click(start)
    await waitFor(() => expect(puts(calls).map((c) => c.url)).toEqual([`${base}/plugins/sales`, `${base}/plugins/sales/audience`]))
    expect(puts(calls)[1].body).toEqual({ subjects: [{ type: 'everyone', id: '' }], revision: 0 })
  })
})
