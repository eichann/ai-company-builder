/** `acb-kit create` and `acb-kit sync-parts`: a new plugin from the sample, and the kit's screen parts copied in. */
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_PACKAGE_DIR_RE } from './contract'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(KIT, '..')
export const SAMPLE_DIR = join(KIT, 'sample', 'sample-corporate-sales@0.1.0')
export const SAMPLE_DATA = join(KIT, 'sample', 'sample-corporate-sales.sample.json')

/** The kit's parts a screen loads from its own package (the frame reads nothing else). */
export function partsFiles(): Record<string, string> {
  const tokens = ['primitives.css', 'theme.css'].map(f => readFileSync(join(REPO, 'shared', 'design-tokens', f), 'utf8')).join('\n')
  return {
    'acb-bridge.js': readFileSync(join(KIT, 'ui-parts', 'acb-bridge.js'), 'utf8'),
    'acb-parts.css': readFileSync(join(KIT, 'ui-parts', 'acb-parts.css'), 'utf8'),
    'acb-tokens.css': `/* The app's design tokens (copied by acb-kit from shared/design-tokens; do not edit here). */\n${tokens}`,
  }
}

export function syncParts(versionDir: string): string[] {
  const written: string[] = []
  for (const [name, text] of Object.entries(partsFiles())) {
    writeFileSync(join(versionDir, 'ui', name), text)
    written.push(`ui/${name}`)
  }
  return written
}

/** A new plugin `<id>@0.1.0` beside its sample company, from the kit's sample. */
export function createPlugin(id: string, label: string, into: string): { dir: string; data: string } {
  const folder = `${id}@0.1.0`
  if (!PLUGIN_PACKAGE_DIR_RE.test(folder)) throw new Error('id は英小文字で始まる英小文字・数字・- にしてください（40文字まで）')
  const dir = join(into, folder)
  const data = join(into, `${id}.sample.json`)
  if (existsSync(dir) || existsSync(data)) throw new Error(`${dir} か ${data} がもうあります`)
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const yamlPath = join(dir, 'plugin.yaml')
  const yaml = readFileSync(yamlPath, 'utf8')
    .replace(/^# [\s\S]*?\nid: .*$/m, `id: ${id}`)
    .replace(/^label: .*$/m, `label: ${label}`)
    .replace(/^description: .*$/m, `description: ${label}`)
  writeFileSync(yamlPath, yaml)
  cpSync(SAMPLE_DATA, data)
  // The practice connector the sample's test company installs (`acb-kit preview --real`), unless one is there.
  // In connectors/ (not a version folder at the top: the plugin repository's CI checks and releases only those).
  const connector = join(into, 'connectors', 'sample-hub@0.1.0')
  if (!existsSync(connector)) cpSync(join(SAMPLE_DIR, '..', 'connectors', 'sample-hub@0.1.0'), connector, { recursive: true })
  syncParts(dir)
  return { dir, data }
}
