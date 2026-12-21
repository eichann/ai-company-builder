/** `acb-kit create` and `acb-kit sync-parts`: a new plugin from one of the kit's samples, and the kit's screen parts copied in. */
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_PACKAGE_DIR_RE } from './contract'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(KIT, '..')
export const SAMPLE_DIR = join(KIT, 'sample', 'sample-corporate-sales@0.1.0')
export const SAMPLE_DATA = join(KIT, 'sample', 'sample-corporate-sales.sample.json')
/** The ACB-only sample: no connector, no operation on an outside system (`acb-kit create --kind acb-only`). */
export const ACB_ONLY_DIR = join(KIT, 'sample', 'sample-team-requests@0.1.0')
export const ACB_ONLY_DATA = join(KIT, 'sample', 'sample-team-requests.sample.json')

/** What a new plugin starts from: one that works only inside ACB, or one bound to a connector. */
export const PLUGIN_KINDS = ['acb-only', 'connector'] as const
export type PluginKind = (typeof PLUGIN_KINDS)[number]
const START: Record<PluginKind, { dir: string; data: string }> = {
  'acb-only': { dir: ACB_ONLY_DIR, data: ACB_ONLY_DATA },
  connector: { dir: SAMPLE_DIR, data: SAMPLE_DATA },
}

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

/**
 * A new plugin `<id>@0.1.0` beside its sample company, from the kit's sample of that kind: `acb-only` (見本の社内の頼みごと,
 * records kept in ACB) or `connector` (見本の法人営業, bound to the practice connector, which is copied in too).
 */
export function createPlugin(id: string, label: string, into: string, kind: PluginKind = 'connector'): { dir: string; data: string } {
  if (!PLUGIN_KINDS.includes(kind)) throw new Error(`--kind は ${PLUGIN_KINDS.join(' か ')} です`)
  const folder = `${id}@0.1.0`
  if (!PLUGIN_PACKAGE_DIR_RE.test(folder)) throw new Error('id は英小文字で始まる英小文字・数字・- にしてください（40文字まで）')
  const dir = join(into, folder)
  const data = join(into, `${id}.sample.json`)
  if (existsSync(dir) || existsSync(data)) throw new Error(`${dir} か ${data} がもうあります`)
  const start = START[kind]
  cpSync(start.dir, dir, { recursive: true })
  const yamlPath = join(dir, 'plugin.yaml')
  const yaml = readFileSync(yamlPath, 'utf8')
    .replace(/^# [\s\S]*?\nid: .*$/m, `id: ${id}`)
    .replace(/^label: .*$/m, `label: ${label}`)
    .replace(/^description: .*$/m, `description: ${label}`)
    // A new plugin starts on the bridge every released app speaks: the sample's 業務の関数 (bridge 3, read only by the
    // newer app) stays in the sample; write `compute` and `bridge: 3` once that app is out.
    .replace(/# 業務の関数（表）[\s\S]*?\n(?=steps:)/, '')
    .replace(/^  bridge: 3$/m, '  bridge: 1')
  writeFileSync(yamlPath, yaml)
  cpSync(start.data, data)
  // The practice connector the sample's test company installs (`acb-kit preview --real`), unless one is there.
  // In connectors/ (not a version folder at the top: the plugin repository's CI checks and releases only those).
  const connector = join(into, 'connectors', 'sample-hub@0.1.0')
  if (kind === 'connector' && !existsSync(connector)) cpSync(join(SAMPLE_DIR, '..', 'connectors', 'sample-hub@0.1.0'), connector, { recursive: true })
  syncParts(dir)
  return { dir, data }
}
