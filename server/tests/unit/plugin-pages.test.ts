/**
 * A connector's pages (contract 4, shared/core/plugin-pages.ts) and the outside page of a record
 * (services/plugins/plugin-pages.ts). Guards:
 * - `pages` is written only in a contract-4 connector, its paths hold only fixed characters, `{id}` once and
 *   `{account}` at most once, for the connector's own objects; a combined use keeps the business plugin's objects only;
 * - a page opens only on a host the core knows as the service's web screen, https, with ids of an outside id's shape;
 * - the page of a record only for one the plugin brought in through its current connection, the account bound.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { combineUse, validatePluginPackage, type PluginPackage } from '../../../shared/core/plugins'
import { outsidePageUrl } from '../../../shared/core/plugin-pages'
import { createPluginPages } from '../../src/services/plugins/plugin-pages'

const FIXTURES = join(__dirname, '../fixtures/plugins')
const manifestOf = (name: string) => readFileSync(join(FIXTURES, name, 'plugin.yaml'), 'utf8')
const typesOf = (name: string, files: string[]) => Object.fromEntries(files.map(f => [f, readFileSync(join(FIXTURES, name, 'types', `${f}.md`), 'utf8')]))
const HUB = manifestOf('sample-hub')
const PAGES = 'pages:\n  host: app.hubspot.com\n  objects:\n    deal: "/contacts/{account}/record/0-3/{id}"\n    company: "/contacts/{account}/company/{id}"\n'
const hubAt = (contract: number, pages = PAGES) => `${HUB.replace('contract: 1', `contract: ${contract}`)}\n${pages}`
const check = (manifest: string) => validatePluginPackage({ manifest, types: {} })
const errorsOf = (manifest: string) => { const r = check(manifest); return r.ok ? '' : r.errors.join('\n') }

describe('つなぎ先の pages は版 4 でだけ書け、道は決まった文字と {id}・{account} だけ', () => {
  it('reads a contract-4 connector\'s pages', () => {
    const r = check(hubAt(4))
    expect(r.ok, errorsOf(hubAt(4))).toBe(true)
    if (r.ok) expect(r.value.manifest.pages).toEqual({ host: 'app.hubspot.com', objects: { deal: '/contacts/{account}/record/0-3/{id}', company: '/contacts/{account}/company/{id}' } })
  })

  it('refuses pages below contract 4, and on a business plugin', () => {
    for (const c of [1, 2, 3]) expect(errorsOf(hubAt(c).replace(/\n(id: sample-hub)/, '\n$1')), String(c)).toContain('「pages」は contract: 4 の包みだけに書けます')
    expect(errorsOf(`${manifestOf('sample-sales').replace(/contract: \d/, 'contract: 4')}\n${PAGES}`)).toContain('「pages」はつなぎ先のプラグイン（service のあるもの）だけに書けます')
  })

  it('refuses a path or host that could point elsewhere', () => {
    const page = (path: string, host = 'app.hubspot.com') => errorsOf(hubAt(4, `pages:\n  host: ${host}\n  objects:\n    deal: "${path}"\n`))
    expect(page('/r/{id}')).toBe('')
    for (const bad of ['/r/{account}', '/r/{id}/{id}', '/{account}/{account}/{id}', 'r/{id}', '/r/{id}?x=1', '/r/../{id}', '//evil.example/{id}', '/r/{name}/{id}', '/r/%2e%2e/{id}', `/${'a'.repeat(300)}/{id}`]) {
      expect(page(bad), bad).toMatch(/pages の「deal」/)
    }
    for (const host of ['"*.hubspot.com"', 'App.hubspot.com', 'https://app.hubspot.com', 'app.hubspot.com:8443', 'localhost']) expect(page('/r/{id}', host), host).toContain('pages の host')
    expect(errorsOf(hubAt(4, 'pages:\n  host: app.hubspot.com\n  objects:\n    ticket: "/t/{id}"\n'))).toContain('pages の「ticket」は objects にありません')
    expect(errorsOf(hubAt(4, 'pages:\n  host: app.hubspot.com\n  objects: { deal: "/r/{id}" }\n  query: x\n'))).toMatch(/pages: .*query/)
  })

  it('a combined use keeps the pages of the objects the business plugin uses only; below contract 4 there are none', () => {
    const sales = validatePluginPackage({ manifest: manifestOf('sample-sales'), types: typesOf('sample-sales', ['deal', 'customer']) })
    if (!sales.ok) throw new Error(sales.errors.join('\n'))
    const combined = (manifest: string) => {
      const hub = check(manifest)
      if (!hub.ok) throw new Error(hub.errors.join('\n'))
      const use = combineUse(sales.value as PluginPackage, hub.value.manifest)
      if (!use.ok) throw new Error(use.errors.join('\n'))
      return { hub: hub.value.manifest, use: use.value.manifest }
    }
    // A connector object the business plugin does not use (a ticket), with a page of its own.
    const withTicket = hubAt(4, `${PAGES}    ticket: "/t/{id}"\n`).replace('\nobjects:\n', '\nobjects:\n  ticket:\n    get: { method: GET, path: "/crm/objects/2026-03/tickets/{id}" }\n')
    const { hub, use } = combined(withTicket)
    expect(Object.keys(hub.pages!.objects)).toContain('ticket')
    expect(use.pages).toEqual({ host: 'app.hubspot.com', objects: { deal: '/contacts/{account}/record/0-3/{id}', company: '/contacts/{account}/company/{id}' } })
    const before = combined(HUB)
    expect(before.hub).not.toHaveProperty('pages')
    expect(before.use).not.toHaveProperty('pages')
  })
})

describe('外の画面の URL は、サービスの画面のホストで、外の番号の形のときだけ作る', () => {
  const pages = { host: 'app.example.com', objects: { deal: '/p/{account}/deal/{id}', note: '/n/{id}' } }
  const web = ['app.example.com']
  it('builds https on the declared host', () => {
    expect(outsidePageUrl(pages, web, 'deal', '123', 'd-9_x')).toBe('https://app.example.com/p/123/deal/d-9_x')
    expect(outsidePageUrl(pages, web, 'note', null, '5')).toBe('https://app.example.com/n/5')
  })
  it('opens nothing on a host the service does not have, for another object, or with ids of another shape', () => {
    expect(outsidePageUrl(pages, ['app.other.com'], 'deal', '123', '9')).toBeNull()
    expect(outsidePageUrl(pages, [], 'deal', '123', '9')).toBeNull()
    expect(outsidePageUrl(undefined, web, 'deal', '123', '9')).toBeNull()
    expect(outsidePageUrl(pages, web, 'company', '123', '9')).toBeNull()
    expect(outsidePageUrl(pages, web, 'toString', '123', '9')).toBeNull()
    for (const id of ['../9', '9/../x', 'a b', '9?x', '%2f', '', 'x'.repeat(101)]) expect(outsidePageUrl(pages, web, 'deal', '123', id), id).toBeNull()
    for (const account of [null, '1/2', '..', '@evil.example']) expect(outsidePageUrl(pages, web, 'deal', account, '9'), String(account)).toBeNull()
    expect(outsidePageUrl({ host: 'app.example.com', objects: { deal: '//evil.example/{id}' } }, web, 'deal', null, '9')).toBeNull()
  })
})

describe('記録の外の画面は、このプラグインがいまの接続で取り込んだ記録で、アカウントが決まっているときだけ', () => {
  const link = { pluginId: 'sales', connectionId: 'conn-2', accountId: '123', object: 'deal', externalId: '9', recordId: 'deal-1', externalUpdatedAt: null, seenAt: '' }
  const plugin = {
    pluginId: 'sales', version: '1.0.0', mappingVersion: 1, connectorId: 'hub', connectorVersion: '0.1.0', keyId: 'k1', connectionId: 'conn-2', accountId: '123',
    manifest: { service: 'hubspot', pages: { host: 'app.hubspot.com', objects: { deal: '/contacts/{account}/record/0-3/{id}' } } },
  }
  /** The company's rows now: the record's link and the two installs (changed by a case between the build and `still`). */
  const rows = () => ({
    link: link as typeof link | null,
    own: { pluginId: 'sales', version: '1.0.0', enabled: true, mappingVersion: 1, connectionId: 'conn-2', accountId: null as string | null, keyId: null },
    hub: { pluginId: 'hub', version: '0.1.0', enabled: true, mappingVersion: 1, connectionId: 'conn-2', accountId: '123' as string | null, keyId: 'k1' },
  })
  const make = (now: ReturnType<typeof rows>, p: object | null) => createPluginPages({
    companyData: { forCompany: () => ({ plugins: { linkOfRecord: () => now.link, install: (id: string) => (id === 'sales' ? now.own : id === 'hub' ? now.hub : null) } }) } as never,
    plugins: { active: async () => (p ? { ok: true, plugin: p } : { ok: false, problem: 'off' }) as never },
  })
  const page = (now: ReturnType<typeof rows>, p: object | null = plugin) => make(now, p).outsidePage('co', 'sales', 'deal-1')

  it('gives the page of a record the plugin brought in now, still while nothing it was built from changed', async () => {
    const got = await page(rows())
    expect(got?.url).toBe('https://app.hubspot.com/contacts/123/record/0-3/9')
    expect(got?.still()).toBe(true)
  })

  it('gives none otherwise', async () => {
    const r = rows
    expect(await page({ ...r(), link: null })).toBeNull()
    expect(await page({ ...r(), link: { ...link, pluginId: 'other' } })).toBeNull()
    expect(await page({ ...r(), link: { ...link, connectionId: 'conn-1' } })).toBeNull()
    expect(await page({ ...r(), link: { ...link, accountId: '999' } })).toBeNull()
    expect(await page(r(), { ...plugin, accountId: null })).toBeNull()
    expect(await page(r(), null)).toBeNull()
    // A service the core knows no web screen of (a company's own registration): nothing opens.
    expect(await page(r(), { ...plugin, manifest: { ...plugin.manifest, service: 'company-crm' } })).toBeNull()
    // A declared host that is not the service's web screen.
    expect(await page(r(), { ...plugin, manifest: { ...plugin.manifest, pages: { ...plugin.manifest.pages, host: 'api.hubapi.com' } } })).toBeNull()
  })

  it('is no longer still once the link, the connection, its account or the plugin changed after the build', async () => {
    const changes: Array<(now: ReturnType<typeof rows>) => void> = [
      now => { now.link = null },
      now => { now.link = { ...link, externalId: '10' } },
      now => { now.link = { ...link, object: 'company' } },
      now => { now.link = { ...link, pluginId: 'other' } },
      now => { now.link = { ...link, connectionId: 'conn-3' } },
      now => { now.link = { ...link, accountId: '999' } },
      now => { now.hub = { ...now.hub, connectionId: 'conn-3' } },
      now => { now.hub = { ...now.hub, accountId: '999' } },
      now => { now.hub = { ...now.hub, enabled: false } },
      now => { now.own = { ...now.own, version: '1.1.0' } },
    ]
    for (const [i, change] of changes.entries()) {
      const now = rows()
      const got = await page(now)
      change(now)
      expect(got?.still(), String(i)).toBe(false)
    }
  })
})
