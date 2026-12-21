/**
 * What the one-file demo carries (export.ts writes it as JSON into the page; the demo host in the client —
 * client/tests/plugin-demo — reads it). The page is the real ACB app shell built with a fake preload API, the
 * plugin's own screen in the real plugin frame, the sample company in memory, and the scripts to play.
 */
import type { PluginManifest, TypeDefinition } from '../contract'
import type { RunScript } from '../run-player'
import type { SampleData } from '../sample-data'
import type { AssumedSeed } from './assumed-ops'
import type { ConsultItem } from './run-script'
import type { DemoStep } from './script'

export interface DemoData {
  title: string
  plugin: { id: string; version: string; label: string }
  manifest: PluginManifest
  /** plugin.yaml as written and the package's file paths: the app's own reading of the screens (screensOfPackage). */
  manifestText: string
  packageFiles: string[]
  types: Array<[string, TypeDefinition]>
  sample: SampleData
  /** Screen entry → the frame's whole document (its files inline, the demo's frame helper, the frame's policy). */
  frames: Record<string, string>
  steps: DemoStep[]
  runs: RunScript[]
  consult: ConsultItem[]
  guide: 'side' | 'bar'
  /** What the assumed ops play from (null: this demo has none, and they are refused as in the app). */
  world: AssumedSeed | null
  /** How long a check waits for the screen (longer when AI runs play between a press and what it shows). */
  checkWaitMs: number
}
