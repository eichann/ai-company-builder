/** A version folder and its sample company, ready for the preview, the screens and the screen tests. */
import { checkFolder, type CheckResult } from './checker'
import { loadSampleData, typesWithCore, type SampleData } from './sample-data'
import { createWorld, type World } from './world'

export interface Loaded {
  check: CheckResult
  data: SampleData
  world: World
}

/** Throws with the checker's errors when the package or the sample cannot be used at all. `now`: the sample company's clock (absent: the real one). */
export function loadPlugin(dir: string, samplePath: string, now?: () => string): Loaded {
  const check = checkFolder(dir, samplePath)
  const blocking = check.findings.filter(f => f.severity === 'error' && (f.rule === 'package' || f.rule === 'sample-data'))
  if (!check.manifest || blocking.length > 0) {
    throw new Error(['包みか見本データに直すところがあります（acb-kit check で確かめてください）:', ...blocking.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  }
  const data = loadSampleData(samplePath)
  const world = createWorld({ manifest: check.manifest, types: typesWithCore(check.types), data, ...(now ? { now } : {}) })
  return { check, data, world }
}

/** The same company on the day the plugin is put in: its people, roles and settings, and no record yet. */
export function onTheFirstDay(loaded: Loaded): Loaded {
  const data = { ...loaded.data, records: [] }
  return { ...loaded, data, world: createWorld({ manifest: loaded.world.manifest, types: loaded.world.types, data }) }
}
