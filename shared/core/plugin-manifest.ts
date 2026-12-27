/**
 * Reading `plugin.yaml` (`parsePluginManifest`): the keys common to both
 * roles, then a connector's part (`plugin-connector-declaration.ts`), a
 * browser connector's (`plugin-browser-declaration.ts`) or a business
 * plugin's (`plugin-business-declaration.ts`), chosen by whether it names a
 * `service`, a `browser` or neither. Type-dependent checks are in `plugin-package.ts`.
 */
import { BROWSER_KEY, parseBrowserConnector } from './plugin-browser-declaration'
import { BUSINESS_KEYS, NOT_IN_BUSINESS, parseBusiness } from './plugin-business-declaration'
import { BUSINESS_V3_KEYS, CONNECTOR_V3_KEYS } from './plugin-call-declaration'
import { CONNECTOR_KEYS, CONNECTOR_V4_KEYS, NOT_IN_CONNECTOR, parseConnector } from './plugin-connector-declaration'
import { FLOW_KEYS, parseFlow, stepSendsProblems } from './plugin-flow-declaration'
import {
  PLUGIN_CONTRACT, PLUGIN_CONTRACTS, PLUGIN_CONTRACT_V2, PLUGIN_CONTRACT_V3, PLUGIN_CONTRACT_V4, PLUGIN_ID_RE, PLUGIN_VERSION_RE, type PluginKind, type PluginManifest, type PluginParsed, type PluginRole,
  isOutsideStep,
} from './plugin-declaration'
import { COMPANY_ID_RE, isStr, strList, unknownKeys } from './plugin-declaration-rules'
import { isYamlMap, parseYamlLite } from './yaml-lite'

const COMMON_KEYS: readonly string[] = ['id', 'label', 'version', 'kind', 'contract', 'description', 'available_to']

/** Parse and validate `plugin.yaml`. Type-dependent checks are in `validatePluginPackage`, a business plugin's use of its connector in `combineUse`. */
export function parsePluginManifest(text: string): PluginParsed<PluginManifest> {
  const yaml = parseYamlLite(text)
  if (!yaml.ok) return { ok: false, errors: [`${yaml.line} 行目: ${yaml.error}`] }
  const raw = yaml.value
  if (!isYamlMap(raw)) return { ok: false, errors: ['宣言は「項目名: 値」の形で書いてください'] }
  const errors: string[] = []
  const err = (m: string) => { if (errors.length < 50) errors.push(m) }
  // One with a service connects; one without owns types (owner decision 2026-11-01). One with
  // `browser` operates a site in the app's browser window (a browser connector, 2026-11-20).
  const browser = raw[BROWSER_KEY] !== undefined
  const role: PluginRole = raw.service === undefined && !browser ? 'business' : 'connector'
  const contract = typeof raw.contract === 'number' && PLUGIN_CONTRACTS.includes(raw.contract) ? raw.contract : null
  // Contract 2's flow keys: a business plugin's, and only when it says contract 2 (contract 1 stays exactly as it was).
  const flowReasons: Record<string, string> = Object.fromEntries(FLOW_KEYS.map(k => [k, role === 'connector'
    ? `「${k}」は業務のプラグインだけに書けます（つなぎ先は業務の流れを持ちません）`
    : `「${k}」は contract: ${PLUGIN_CONTRACT_V2} の包みだけに書けます`]))
  const flowAllowed = role === 'business' && contract !== null && contract >= PLUGIN_CONTRACT_V2 ? FLOW_KEYS : []
  // Contract 3's keys: refused below it with the reason, as the flow keys are; a role's keys never on the other role.
  const atV3 = contract !== null && contract >= PLUGIN_CONTRACT_V3
  const v3Reasons: Record<string, string> = Object.fromEntries([...CONNECTOR_V3_KEYS, ...BUSINESS_V3_KEYS].map(k => [k, role === 'business' && !BUSINESS_V3_KEYS.includes(k)
    ? `「${k}」はつなぎ先のプラグイン（service のあるもの）だけに書けます`
    : `「${k}」は contract: ${PLUGIN_CONTRACT_V3} の包みだけに書けます`]))
  // Contract 4's keys likewise (a connector's only).
  const atV4 = contract !== null && contract >= PLUGIN_CONTRACT_V4
  const v4Reasons: Record<string, string> = Object.fromEntries(CONNECTOR_V4_KEYS.map(k => [k, role === 'business'
    ? `「${k}」はつなぎ先のプラグイン（service のあるもの）だけに書けます`
    : `「${k}」は contract: ${PLUGIN_CONTRACT_V4} の包みだけに書けます`]))
  if (browser) {
    // A browser connector is nothing of an API connector or a business plugin: every such key is refused with the reason.
    const notHere = [...CONNECTOR_KEYS, ...CONNECTOR_V3_KEYS, ...CONNECTOR_V4_KEYS, ...BUSINESS_KEYS, ...BUSINESS_V3_KEYS, ...FLOW_KEYS, ...Object.keys(NOT_IN_CONNECTOR)]
    const reasons = Object.fromEntries(notHere.map(k => [k, k === 'service'
      ? 'service（API のつなぎ先）と browser（ブラウザのつなぎ先）は一緒に書けません'
      : `「${k}」はブラウザのつなぎ先（browser のあるもの）には書けません`]))
    unknownKeys('', raw, [...COMMON_KEYS, BROWSER_KEY], err, reasons)
  } else if (role === 'connector') unknownKeys('', raw, [...COMMON_KEYS, ...CONNECTOR_KEYS, ...(atV3 ? CONNECTOR_V3_KEYS : []), ...(atV4 ? CONNECTOR_V4_KEYS : [])], err, { ...flowReasons, ...v3Reasons, ...v4Reasons, ...NOT_IN_CONNECTOR })
  else unknownKeys('', raw, [...COMMON_KEYS, ...BUSINESS_KEYS, ...flowAllowed, ...(atV3 ? BUSINESS_V3_KEYS : [])], err, { ...flowReasons, ...v3Reasons, ...v4Reasons, ...NOT_IN_BUSINESS })

  const id = raw.id
  if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id) || id.length > 40) err('id は英小文字・数字・- で書いてください（40文字まで）')
  if (!isStr(raw.label)) err('label（画面に出す名前）を書いてください')
  if (typeof raw.version !== 'string' || !PLUGIN_VERSION_RE.test(raw.version)) err('version は "0.1.0" のように書いてください')
  if (contract === null) err(`contract が ${String(raw.contract)} です。このサーバーが分かるのは ${PLUGIN_CONTRACTS.join(' / ')} です`)
  const kind = raw.kind ?? 'official'
  if (kind !== 'official' && kind !== 'company') err('kind は official か company です')
  if (raw.description !== undefined && typeof raw.description !== 'string') err('description は文字で書いてください')

  let availableTo: string[] | null = null
  if (raw.available_to !== undefined) {
    const list = strList(raw.available_to)
    if (!list || list.length === 0 || list.length > 200 || !list.every(c => COMPANY_ID_RE.test(c))) err('available_to は使える会社の id の並び（1〜200件）で書いてください')
    else if (new Set(list).size !== list.length) err('available_to に同じ会社が2回書かれています')
    else availableTo = list
  }
  if (kind === 'company' && availableTo === null) err('kind: company の包みには available_to（使える会社）が要ります')

  const common = {
    id: id as string, label: raw.label as string, version: raw.version as string, kind: kind as PluginKind, contract: contract ?? PLUGIN_CONTRACT,
    description: typeof raw.description === 'string' ? raw.description : null, availableTo,
  }
  const parsed = browser ? parseBrowserConnector(raw, err, common) : role === 'connector' ? parseConnector(raw, err, common) : parseBusiness(raw, err, common)
  const value = flowAllowed.length > 0 ? { ...parsed, ...parseFlow(raw, err) } : parsed
  const uses = 'uses' in value ? value.uses : undefined
  // A connector is named to be used; what it tells is a use too, once a step starts on it.
  if (uses && !Object.values({ objects: uses.objects, operations: uses.operations, calls: uses.calls, events: uses.events, works: uses.works }).some(u => u && Object.keys(u).length > 0)
    && !Object.values(value.steps ?? {}).some(isOutsideStep)) err('connector を書いたら、使う objects か operations を書いてください（知らせだけを使う時は、それで始まる手順を書いてください）')
  if ('steps' in value && 'operations' in value) {
    for (const m of stepSendsProblems(value.steps, { ...uses?.operations, ...value.operations })) err(m)
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value }
}
