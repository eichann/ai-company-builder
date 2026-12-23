/**
 * 「見込みの金額はまとめて承認」's company setting (owner decisions 2026-12-17 and 2026-12-20): per money field
 * (`money: true`) of an installed business plugin, the threshold in whole yen and the window of one batch card
 * (shared/core/money-batch.ts holds the rule). Owners and admins read and change it; every change is in the plugin's
 * history. No setting = every change of the field is approved one by one (as before).
 *
 * `settingOf` is what the approvals read (services/approval-batches.ts, bound in composition): it answers a setting only
 * while the field is still a money field of the plugin as installed now — a field no longer money, or a plugin no longer
 * installed or on the shelf, has none (fails closed: one by one).
 */
import { MONEY_BATCH_WINDOW_LABELS, parseMoneyBatchSetting, type MoneyBatchSetting } from '../../../shared/core/money-batch'
import { yenText } from '../../../shared/core/money'
import type { PluginPackage } from '../../../shared/core/plugins'
import { isMoneyField } from '../../../shared/core/record-types'
import type { PluginMoneyBatchesView } from '../../../shared/types/plugins'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { PluginShelf } from './plugin-shelf'
import { PLUGIN_NOT_FOUND, PLUGINS_FORBIDDEN } from './plugin-service-common'

export const MONEY_BATCH_BAD_BODY = '金額は1円以上の整数で、まとめる単位は「1日ごと」か「1週間ごと」を選んでください（まとめないときは空にします）'
export const MONEY_FIELD_NOT_FOUND = { error: 'この業務に、その金額の欄はありません', code: 'MONEY_FIELD_NOT_FOUND' } as const

export interface PluginMoneyBatchDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  shelf: PluginShelf
}

/** A money field of a business plugin: `money: true` on a type it owns. */
type MoneyField = { field: string; label: string; typeLabel: string; typeName: string }

/**
 * The money fields a setting may name: a field name that is a field of two of the plugin's types is left out (its
 * changes are approved one by one) — the setting is kept by field name, and one threshold must never cover two fields.
 */
export function moneyFieldsOf(pkg: PluginPackage): MoneyField[] {
  const types = Object.values(pkg.types)
  const out: MoneyField[] = []
  for (const [typeName, type] of Object.entries(pkg.types)) {
    for (const [field, def] of Object.entries(type.fields)) {
      if (!isMoneyField(type, field)) continue
      if (types.filter(t => Object.prototype.hasOwnProperty.call(t.fields, field)).length > 1) continue
      out.push({ field, label: def.label, typeLabel: type.label, typeName })
    }
  }
  return out
}

export function createPluginMoneyBatches(deps: PluginMoneyBatchDeps) {
  const { companyData, clock, shelf } = deps

  /** The installed business plugin's package (any switch position), or null. */
  function installed(companyId: string, pluginId: unknown): PluginPackage | null {
    if (typeof pluginId !== 'string' || pluginId.length > 40) return null
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    const pkg = install ? shelf.find(companyId, pluginId, install.version)?.pkg : undefined
    return pkg && pkg.manifest.role === 'business' ? pkg : null
  }

  function view(companyId: string, pluginId: string, pkg: PluginPackage): PluginMoneyBatchesView {
    const rows = new Map(companyData.forCompany(companyId).plugins.moneyBatches(pluginId).map(r => [r.field, r]))
    return {
      pluginId,
      fields: moneyFieldsOf(pkg).map(({ typeName, ...f }) => {
        const found = rows.get(f.field)
        const row = found && found.recordType === typeName ? found : undefined
        const s = row ? parseMoneyBatchSetting(row) : null
        return { ...f, setting: s ? { thresholdYen: s.thresholdYen, window: s.window } : null, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy ?? null }
      }),
    }
  }

  const notFound = () => refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })

  return {
    /** The batch setting of a money field as the plugin is installed now; null = approved one by one. */
    settingOf(companyId: string, pluginId: string, field: string): MoneyBatchSetting | null {
      const pkg = installed(companyId, pluginId)
      const money = pkg ? moneyFieldsOf(pkg).find(f => f.field === field) : undefined
      if (!money) return null
      const row = companyData.forCompany(companyId).plugins.moneyBatches(pluginId).find(r => r.field === field)
      // Set while the field was on another record type (an earlier version): not this field's setting.
      return row && row.recordType === money.typeName ? parseMoneyBatchSetting(row) : null
    },

    /** GET …/plugins/:pluginId/money-batches (owner/admin). */
    get(member: Member, pluginId: string): Outcome<PluginMoneyBatchesView> {
      const role = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!role.ok) return role
      const pkg = installed(member.companyId, pluginId)
      return pkg ? ok(view(member.companyId, pluginId, pkg)) : notFound()
    },

    /** PUT …/plugins/:pluginId/money-batches/:field (owner/admin): `{ thresholdYen, window }`, or `{ setting: null }` to stop batching. */
    update(member: Member, pluginId: string, field: string, body: unknown): Outcome<PluginMoneyBatchesView> {
      const role = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!role.ok) return role
      const pkg = installed(member.companyId, pluginId)
      if (!pkg) return notFound()
      const money = moneyFieldsOf(pkg).find(f => f.field === field)
      if (!money) return refuse('not-found', MONEY_FIELD_NOT_FOUND.error, { code: MONEY_FIELD_NOT_FOUND.code })
      const off = typeof body === 'object' && body !== null && 'setting' in body && (body as { setting: unknown }).setting === null
      const setting = off ? null : parseMoneyBatchSetting(body)
      if (!off && !setting) return refuse('bad-request', MONEY_BATCH_BAD_BODY, { code: 'BAD_VALUE' })
      const at = clock.now()
      const change = setting
        ? { field, thresholdYen: setting.thresholdYen, window: setting.window, words: `${yenText(setting.thresholdYen)}未満を${MONEY_BATCH_WINDOW_LABELS[setting.window]}にまとめる` }
        : { field, words: '1件ずつ承認する' }
      companyData.forCompany(member.companyId).plugins.saveMoneyBatch(pluginId, field,
        setting ? { pluginId, field, recordType: money.typeName, thresholdYen: setting.thresholdYen, window: setting.window, updatedBy: member.userId, updatedAt: at } : null,
        { id: deps.ids.newId(), pluginId, action: 'money-batch', at, by: member.userId, change: JSON.stringify(change) })
      return ok(view(member.companyId, pluginId, pkg))
    },
  }
}

export type PluginMoneyBatches = ReturnType<typeof createPluginMoneyBatches>
