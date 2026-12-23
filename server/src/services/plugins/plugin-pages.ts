/**
 * The outside page of a record (a connector's `pages`, contract 4: shared/core/plugin-pages.ts): the service's own
 * web screen of the object the record stands for, built here from the record's link to it — never from what a screen
 * sends. Only a record brought in by the plugin through its current connection, with the account bound, and only on
 * one of the service's web hosts as the core knows them. Whether the member may read the record is the caller's
 * check (the door's `recordOf`), asked again after this answer's await, with `still` (no await) right before answering.
 */
import { builtinBrokerService } from '../../../shared/core/key-broker'
import { outsidePageUrl } from '../../../shared/core/plugin-pages'
import type { CompanyDataSource } from '../../ports/company-data'
import { installsAsPrepared } from './plugin-connector'
import type { PluginService } from './plugins'

export interface PluginPagesDeps {
  companyData: CompanyDataSource
  plugins: Pick<PluginService, 'active'>
}

export function createPluginPages(deps: PluginPagesDeps) {
  return {
    /**
     * The page's https URL, or null (not linked, another connection, no page declared, or a host the core does not
     * know for the service). `still()`: the plugin, its connection and account, and the record's link are as the URL
     * was built from (read now, no await) — asked by the caller after its own awaits.
     */
    async outsidePage(companyId: string, pluginId: string, recordId: string): Promise<{ url: string; still: () => boolean } | null> {
      const active = await deps.plugins.active(companyId, pluginId)
      if (!active.ok) return null
      const plugin = active.plugin
      const repo = deps.companyData.forCompany(companyId).plugins
      const link = repo.linkOfRecord(recordId)
      if (!link || link.pluginId !== pluginId || link.connectionId !== plugin.connectionId || link.accountId !== plugin.accountId) return null
      const webHosts = builtinBrokerService(plugin.manifest.service)?.webHosts ?? []
      const url = outsidePageUrl(plugin.manifest.pages, webHosts, link.object, link.accountId, link.externalId)
      if (url === null) return null
      const still = () => {
        const now = repo.linkOfRecord(recordId)
        return installsAsPrepared(repo, plugin) === null && repo.install(plugin.connectorId)?.accountId === plugin.accountId
          && now !== null && now.pluginId === link.pluginId && now.connectionId === link.connectionId && now.accountId === link.accountId
          && now.object === link.object && now.externalId === link.externalId
      }
      return { url, still }
    },
  }
}
