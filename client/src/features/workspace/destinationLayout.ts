// The destination frame's sizes (UX stage 5, plan 4): a fixed destination strip, then the chosen
// destination's list column, the middle (the open tabs) and the consultation on the right. No bottom
// panel. Saved per company under its own key, `frameLayout:<company id>`, never the classic frame's
// `layout:<company id>`: switching back shows the classic layout as the member left it.
// The size rules are layoutTree.ts's, applied to the window minus the strip.
import { DEFAULT_LAYOUT, PANE_LIMITS, withPaneSize, type LayoutStorage, type WorkspaceLayout } from './layoutTree'
import { clampWidth } from './panelResize'

/** The strip of destinations at the far left: fixed, never resized or hidden (names always shown). Tailwind `w-20`. */
export const DESTINATION_STRIP_WIDTH = 80
export const DESTINATION_LAYOUT_KEY_PREFIX = 'frameLayout:'
const DESTINATION_LAYOUT_VERSION = 1

const sized = (value: unknown, paneId: string): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const limits = PANE_LIMITS[paneId] ?? {}
  return clampWidth(value, limits.min ?? 0, limits.max ?? Number.POSITIVE_INFINITY)
}

/** What a company saved for this frame, or the first look (list 260, consultation 416) when nothing usable is there. */
export function parseDestinationLayout(raw: string | null): WorkspaceLayout {
  if (!raw) return DEFAULT_LAYOUT
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; list?: unknown; chat?: unknown } | null
    if (!parsed || parsed.version !== DESTINATION_LAYOUT_VERSION) return DEFAULT_LAYOUT
    const list = sized(parsed.list, 'fileTree')
    const chat = sized(parsed.chat, 'chat')
    return {
      ...DEFAULT_LAYOUT,
      files: list == null ? DEFAULT_LAYOUT.files : withPaneSize(DEFAULT_LAYOUT.files, 'fileTree', list),
      screen: chat == null ? DEFAULT_LAYOUT.screen : withPaneSize(DEFAULT_LAYOUT.screen, 'chat', chat),
    }
  } catch {
    return DEFAULT_LAYOUT
  }
}

/** Only the two sizes this frame has: the list column and the consultation. */
export function serializeDestinationLayout(layout: WorkspaceLayout): string {
  const at = (sizes: Array<number | null>, i: number) => sizes[i] ?? undefined
  return JSON.stringify({ version: DESTINATION_LAYOUT_VERSION, list: at(layout.files.sizes, 0), chat: at(layout.screen.sizes, 1) })
}

export const DESTINATION_LAYOUT_STORAGE: LayoutStorage = {
  key: companyId => `${DESTINATION_LAYOUT_KEY_PREFIX}${companyId}`,
  parse: raw => parseDestinationLayout(raw),
  serialize: serializeDestinationLayout,
  reservedWidth: DESTINATION_STRIP_WIDTH,
}
