// The destination frame's sizes (UX stage 5, plan 4): a fixed destination strip, then the chosen
// destination's list column, the middle (the open tabs) and the consultation on the right. No bottom
// panel. Saved per company under its own key, `frameLayout:<company id>`, never the classic frame's
// `layout:<company id>`: switching back shows the classic layout as the member left it.
// The size rules are layoutTree.ts's, applied to the window minus the strip.
import { DEFAULT_LAYOUT, PANE_LIMITS, spareWidth, withPaneSize, type LayoutStorage, type PaneView, type WorkspaceLayout } from './layoutTree'
import { clampWidth } from './panelResize'

/** The strip of destinations at the far left: fixed, never resized or hidden (names always shown). Tailwind `w-20`. */
export const DESTINATION_STRIP_WIDTH = 80
export const DESTINATION_LAYOUT_KEY_PREFIX = 'frameLayout:'
const DESTINATION_LAYOUT_VERSION = 1

/** The list of consultations beside the conversation (ChatSidebar, Tailwind `w-64`). */
export const CONSULTATION_LIST_WIDTH = 256
/** From this window width the list may sit beside the conversation; under it the list goes over the conversation (decision 21・22 #12). */
export const CONSULTATION_LIST_BESIDE_FROM = 1600

/** Where the right side's list of consultations sits: beside the conversation, or folded and opened over it. */
export type ConsultationListPlacement = 'beside' | 'over'

/**
 * Beside only in a window of 1600 px or more, with the consultation shown, and only while the middle keeps its
 * minimum with the list counted: when the middle would get narrower, the list folds (goes over) first, and only
 * then does the window take room from the consultation and the left column. `fitted`: the sizes fitted without
 * the list in the split tree's `width` (the window less the strip). The conversation always stays.
 */
export function consultationListPlacement(fitted: WorkspaceLayout, width: number, view: PaneView): ConsultationListPlacement {
  if (!view.chatShown || width + DESTINATION_STRIP_WIDTH < CONSULTATION_LIST_BESIDE_FROM) return 'over'
  return spareWidth(fitted, width, { ...view, chatAside: 0 }) >= CONSULTATION_LIST_WIDTH ? 'beside' : 'over'
}

/** The member's open / closed choice and the placement it was made in. */
export interface ConsultationListChoice { placement: ConsultationListPlacement; open: boolean }

/**
 * Whether the list is open in `placement`: the member's choice while it was made in this placement, else the
 * placement's default (beside: open, over: folded). So entering a placement folds or opens it, and within one an
 * automatic change never undoes a hand open or close.
 */
export function consultationListOpen(choice: ConsultationListChoice | null, placement: ConsultationListPlacement): boolean {
  return choice && choice.placement === placement ? choice.open : placement === 'beside'
}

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
  chatAside: (fitted, width, view) => consultationListPlacement(fitted, width, view) === 'beside' ? CONSULTATION_LIST_WIDTH : 0,
}
