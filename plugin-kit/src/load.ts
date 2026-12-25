/** A version folder and its sample company, ready for the preview, the screens and the screen tests. */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { checkFolder, type CheckResult } from './checker'
import { combineUse, type PluginManifest } from './contract'
import { loadSampleData, typesWithCore, type SampleData } from './sample-data'
import { createWorld, type World } from './world'

export interface Loaded {
  check: CheckResult
  data: SampleData
  world: World
  /** The practice connector's display name (its declaration's `label`); null: the plugin uses no outside service here. */
  outsideLabel: string | null
}

/** Throws with the checker's errors when the package or the sample cannot be used at all. `now`: the sample company's clock (absent: the real one). */
export function loadPlugin(dir: string, samplePath: string, now?: () => string): Loaded {
  const check = checkFolder(dir, samplePath)
  const blocking = check.findings.filter(f => f.severity === 'error' && (f.rule === 'package' || f.rule === 'sample-data'))
  if (!check.manifest || blocking.length > 0) {
    throw new Error(['包みか見本データに直すところがあります（acb-kit check で確かめてください）:', ...blocking.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  }
  const data = loadSampleData(samplePath)
  const used = withConnector(check, samplePath)
  const world = createWorld({ manifest: used.manifest, types: typesWithCore(check.types), data, ...(now ? { now } : {}) })
  return { check, data, world, outsideLabel: used.label }
}

/** The same company on the day the plugin is put in: its people, roles and settings, and no record yet. */
export function onTheFirstDay(loaded: Loaded): Loaded {
  const data = { ...loaded.data, records: [] }
  return { ...loaded, data, world: createWorld({ manifest: loaded.world.manifest, types: loaded.world.types, data }) }
}

/**
 * A business plugin's own manifest has no operations or objects of its own (its use of a connector is `uses`): the
 * core reads them from the use combined with the connector's declaration (`combineUse`), and so does the sample
 * company, with the practice connector the sample names (`real.connector`). Without one, the manifest as it is.
 */
function withConnector(check: CheckResult, samplePath: string): { manifest: PluginManifest; label: string | null } {
  const manifest = check.manifest!
  const alone = { manifest, label: null }
  if (!manifest.uses) return alone
  let at: unknown
  try { at = (JSON.parse(readFileSync(samplePath, 'utf8')) as { real?: { connector?: unknown } }).real?.connector } catch { return alone }
  if (typeof at !== 'string') return alone
  const dir = resolve(dirname(samplePath), at)
  if (!existsSync(dir)) return alone
  const connector = checkFolder(dir).manifest
  if (!connector) return alone
  const used = combineUse({ manifest, types: check.types }, connector)
  // As the core: a use that does not fit its connector is not put in at all (said, not run without its operations).
  if (!used.ok) throw new Error([`見本のつなぎ先（${at}）と、このプラグインの使い方が合いません:`, ...used.errors.map(e => `- ${e}`)].join('\n'))
  return { manifest: { ...manifest, objects: used.value.manifest.objects, operations: used.value.manifest.operations }, label: connector.label }
}

/**
 * The sample beside a version folder: the version's own (`<id>@<version>.sample.json`, kept with a released version so it
 * keeps passing after the current sample moves on), else the current one (`<id>.sample.json`); null when there is neither.
 */
export function sampleBeside(dir: string): string | null {
  const folder = basename(resolve(dir))
  return [folder, folder.split('@')[0]].map(name => join(dirname(resolve(dir)), `${name}.sample.json`)).find(p => existsSync(p)) ?? null
}
