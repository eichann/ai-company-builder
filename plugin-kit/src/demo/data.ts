/**
 * What the one-file demo carries (export.ts writes it as JSON into the page; the demo host in the client —
 * client/tests/plugin-demo — reads it). The page is the real ACB app shell built with a fake preload API, the
 * plugin's own screen in the real plugin frame, the sample company in memory, and the scripts to play.
 */
import type { PluginMapping } from '../../../shared/core/plugin-mapping'
import type { PluginManifest, TypeDefinition } from '../contract'
import type { RunScript } from '../run-player'
import type { SampleData } from '../sample-data'
import type { ConsultItem } from './run-script'
import type { DemoStep } from './script'
import type { OutsideLookSpec } from './outside-look'

export interface DemoData {
  title: string
  plugin: { id: string; version: string; label: string }
  manifest: PluginManifest
  /** plugin.yaml as written and the package's file paths: the app's own reading of the screens (screensOfPackage). */
  manifestText: string
  packageFiles: string[]
  types: Array<[string, TypeDefinition]>
  sample: SampleData
  /** The mapping's rules, for who approves what a screen asks for (approvals.ts); its table of people is left out. Absent: the plugin has none. */
  mapping?: PluginMapping
  /** The outside service's display name, or the plugin's own. */
  service: string
  /** Screen entry → the frame's whole document (its files inline, the demo's frame helper, the frame's policy). */
  frames: Record<string, string>
  steps: DemoStep[]
  runs: RunScript[]
  consult: ConsultItem[]
  /** The 「外のサービスでの見え方」 looks the script declares (outside-look.ts); empty: none. */
  outside: OutsideLookSpec[]
  /** The text of the package's pages that `documents` fills (a screen's documents.make shows the filled page). */
  pages: Record<string, string>
  /** What each step plays that today's app does not do yet, as the export's trial found it (not-yet.ts); absent: seen as it plays. */
  notYet?: string[][]
  /** How long a check waits for the screen (longer when AI runs play between a press and what it shows). */
  checkWaitMs: number
}
