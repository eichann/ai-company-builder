/** `acb-kit create`: a new plugin from one of the kit's samples, with the kit's screen parts (parts.ts). */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_PACKAGE_DIR_RE, combineUse, type PluginManifest } from './contract'
import { checkFolder } from './checker'
import { syncParts } from './parts'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const SAMPLE_DIR = join(KIT, 'sample', 'sample-corporate-sales@0.1.0')
export const SAMPLE_DATA = join(KIT, 'sample', 'sample-corporate-sales.sample.json')
/** The ACB-only sample: no connector, no operation on an outside system (`acb-kit create --kind acb-only`). */
export const ACB_ONLY_DIR = join(KIT, 'sample', 'sample-team-requests@0.1.0')
export const ACB_ONLY_DATA = join(KIT, 'sample', 'sample-team-requests.sample.json')

/** The practice connector of the kit's own sample. */
export const SAMPLE_CONNECTOR_DIR = join(KIT, 'sample', 'connectors', 'sample-hub@0.1.0')

/** What a new plugin starts from: one that works only inside ACB, or one bound to a connector. */
export const PLUGIN_KINDS = ['acb-only', 'connector'] as const
export type PluginKind = (typeof PLUGIN_KINDS)[number]
const START: Record<PluginKind, { dir: string; data: string }> = {
  'acb-only': { dir: ACB_ONLY_DIR, data: ACB_ONLY_DATA },
  connector: { dir: SAMPLE_DIR, data: SAMPLE_DATA },
}

const SAMPLE_START = START.connector

/**
 * A new plugin `<id>@0.1.0` beside its sample company, from the kit's sample of that kind: `acb-only` (見本の社内の頼みごと,
 * records kept in ACB) or `connector` (見本の法人営業, bound to the practice connector, which is copied in too).
 */
export function createPlugin(id: string, label: string, into: string, kind: PluginKind = 'connector', start = START[kind]): { dir: string; data: string } {
  if (!PLUGIN_KINDS.includes(kind)) throw new Error(`--kind は ${PLUGIN_KINDS.join(' か ')} です`)
  const folder = `${id}@0.1.0`
  if (!PLUGIN_PACKAGE_DIR_RE.test(folder)) throw new Error('id は英小文字で始まる英小文字・数字・- にしてください（40文字まで）')
  const dir = join(into, folder)
  const data = join(into, `${id}.sample.json`)
  if (existsSync(dir) || existsSync(data)) throw new Error(`${dir} か ${data} がもうあります`)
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
  if (kind === 'connector' && !existsSync(connector)) cpSync(SAMPLE_CONNECTOR_DIR, connector, { recursive: true })
  syncParts(dir)
  return { dir, data }
}

export interface CreatedWith { dir: string; data: string; connector: string; /** What to write next, when the connector does not fit the kit's sample. */ next: string[] }

/**
 * A new plugin on one connector the FDE has (`create --with`): its version folder is copied beside the plugin, and the
 * sample company names that copy, so an operation the connector does not declare cannot be used in the practice company
 * either (`combineUse`). When the kit's sales sample fits the connector it is the start; otherwise the ACB-only sample is,
 * with the lines to write said: the kit does not guess which operation a business needs. Nothing is left on a failure.
 */
export function createPluginWith(id: string, label: string, into: string, from: { dir: string; manifest: PluginManifest }): CreatedWith {
  const c = from.manifest
  if (c.browser) throw new Error(`「${c.label}」はブラウザの連携です。業務プラグインの connector にはまだ書けません`)
  const folder = `${c.id}@${c.version}`
  const connector = join(into, 'connectors', folder)
  const copied = !existsSync(connector)
  const start = checkFolder(SAMPLE_DIR)
  const use = start.manifest!.uses!
  const fits = combineUse({ manifest: { ...start.manifest!, uses: { ...use, connector: { id: c.id, minVersion: c.version } } }, types: start.types }, c).ok
  const { dir, data } = createPlugin(id, label, into, 'acb-only', fits ? SAMPLE_START : undefined)
  const undo = () => { rmSync(dir, { recursive: true, force: true }); rmSync(data, { force: true }); if (copied) rmSync(connector, { recursive: true, force: true }) }
  try {
    if (copied) cpSync(from.dir, connector, { recursive: true })
    if (!fits) return { dir, data, connector, next: linesToWrite(c) }
    const yaml = join(dir, 'plugin.yaml')
    writeFileSync(yaml, readFileSync(yaml, 'utf8').replace(/^connector: .*$/m, `connector: ${c.id} >= ${c.version}`))
    const sample = JSON.parse(readFileSync(data, 'utf8')) as { real?: Record<string, unknown> }
    writeFileSync(data, `${JSON.stringify({ ...sample, real: { ...sample.real, connector: `connectors/${folder}` } }, null, 2)}\n`)
    const errors = checkFolder(dir, data).findings.filter(f => f.severity === 'error')
    if (errors.length > 0) throw new Error(`この連携では作れませんでした: ${errors.map(e => e.message).join(' / ')}`)
    return { dir, data, connector, next: [] }
  } catch (err) { undo(); throw err }
}

/** The lines a plugin on this connector writes, with every name as the connector declares it. */
function linesToWrite(c: PluginManifest): string[] {
  const calls = Object.entries(c.calls ?? {})
  return [
    'この連携は、見本の業務とは形が違います。ACB の中だけの形から始めました。使う物だけを plugin.yaml に書き足してください:',
    ...(calls.length ? ['  contract: 3'] : []),
    `  connector: ${c.id} >= ${c.version}`,
    ...(Object.keys(c.objects).length ? ['  objects:', ...Object.keys(c.objects).map(o => `    ${o}: { record_type: <この業務の型> }`)] : []),
    ...(Object.keys(c.operations).length ? ['  operations:', ...Object.entries(c.operations).map(([n, o]) => `    ${n}: { who: [viewer] }   # ${o.label}`)] : []),
    ...(calls.length ? ['  calls:', ...calls.map(([n, k]) => `    ${n}: { who: [admin] }   # ${k.label}`)] : []),
    `見本データ（<id>.sample.json）には  "real": { "connector": "connectors/${c.id}@${c.version}" }  を足します。`,
  ]
}
