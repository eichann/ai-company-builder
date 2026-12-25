/** The places a plugin's screens are shown: what the preview, the screen tests and the demo each show one of. */
import { bridgeHello, type BridgeFrameContext } from './contract'
import type { Loaded } from './load'

/** One place a screen is shown, as the app would show it. */
export interface Slot { id: string; label: string; entry: string; hello: ReturnType<typeof bridgeHello> }

export function slotsOf(loaded: Loaded): Slot[] {
  const { manifest } = loaded.world
  const ui = manifest.ui
  if (!ui) return []
  const out: Slot[] = []
  const add = (label: string, entry: string, context: BridgeFrameContext) => out.push({ id: `s${out.length}`, label, entry, hello: bridgeHello(context) })
  if (ui.tab) add(`タブ「${ui.tab.label}」`, ui.tab.entry, { slot: 'tab' })
  for (const s of ui.recordSections) {
    for (const r of loaded.data.records.filter(x => x.type === s.type)) add(`「${s.label}」— ${r.title}`, s.entry, { slot: 'record_section', recordId: r.id })
  }
  for (const f of ui.fileActions) add(`ファイルの「${f.label}」`, f.entry, { slot: 'file_action', path: '見本/提案書.pdf', isFolder: false })
  return out
}
