/**
 * A business plugin and the connector its sample company names, put together by the core's own rule (`combineUse`): one
 * place finds the folder and joins the two, for `check` (which says what does not fit) and for the sample company (load.ts,
 * which does not start then).
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { CheckResult, Finding } from './checker'
import { combineUse, parsePluginManifest, type PluginManifest, type PluginPackage, type TypeDefinition } from './contract'
import { readPackageFolder } from './package-files'

/** null: nothing to put together (no connector used, or the sample names none that is there). */
export function useOfConnector(manifest: PluginManifest, types: Record<string, TypeDefinition>, samplePath: string): { at: string; connector: PluginManifest; used: ReturnType<typeof combineUse> } | null {
  if (!manifest.uses) return null
  let at: unknown
  try { at = (JSON.parse(readFileSync(samplePath, 'utf8')) as { real?: { connector?: unknown } }).real?.connector } catch { return null }
  if (typeof at !== 'string') return null
  const dir = resolve(dirname(samplePath), at)
  if (!existsSync(dir)) return null
  const parsed = parsePluginManifest(readPackageFolder(dir).manifest ?? '')
  if (!parsed.ok) return null
  return { at, connector: parsed.value, used: combineUse({ manifest, types } as PluginPackage, parsed.value) }
}

export function connectorFindings(r: Pick<CheckResult, 'manifest' | 'types'>, samplePath: string | null): Finding[] {
  if (!r.manifest || !samplePath) return []
  const use = useOfConnector(r.manifest, r.types, samplePath)
  if (!use || use.used.ok) return []
  return use.used.errors.map((e): Finding => ({ rule: 'connector-use', severity: 'error', where: `plugin.yaml（${use.at}）`, message: `${e}。使える物は acb-kit connectors ${use.connector.id} で見られます。無い操作は、連携プラグインを直す別の仕事です` }))
}
