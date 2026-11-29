// The screen's panes as a tree of row / column splits (owner decision D8):
// the chat is one leaf, so a later version can split it into two or four
// panes by changing the tree, not the skeleton. Sizes are saved per company;
// every size rule lives here (2026-11-22 layout proposal, B1):
//
//   - the consultation keeps the width the member chose; widening the window grows the middle;
//   - the left column is 200 px up to half the window (at most 720 px);
//   - the middle is never narrower than MIDDLE_MIN while the window has room for every minimum;
//     a smaller window takes the room from the consultation first, then the left column, never
//     below their minimums (what is saved stays: a wider window shows it again);
//   - the bottom panel (B2) sits under the middle only (under the whole left side while a wide left
//     tab covers the middle: AppShell), 120 px up to where the middle's tabs keep TABS_MIN_HEIGHT;
//     only its height is saved (it starts closed at every start: AppShell state).
//
// What is saved is stale input (another window, another version): checked and clamped when read
// (`parseLayout`), and fitted to the window every time it is drawn (`fitLayout`).
import { clampWidth, collapsingDrag } from './panelResize'

export type SplitDirection = 'row' | 'column'
export interface PaneNode { type: 'pane'; id: string }
export interface SplitNode {
  type: 'split'
  id: string
  direction: SplitDirection
  children: LayoutNode[]
  /** px along the split's direction per child; null = takes the remaining space. */
  sizes: Array<number | null>
}
export type LayoutNode = PaneNode | SplitNode

export interface PaneLimits {
  min?: number
  max?: number
  /** Dragging this pane this far under its min hides it (the consultation). */
  collapseAfter?: number
}

/**
 * The splits of the screen: `screen` (the whole window), `files` (the left column and the middle)
 * and `middle` (the open files and records over the bottom panel).
 */
export interface WorkspaceLayout { screen: SplitNode; files: SplitNode; middle: SplitNode }
export type SplitId = keyof WorkspaceLayout

/** Which panes are on screen: the member hid the left column or the consultation; a wide left tab covers the middle. */
export interface PaneView {
  leftShown: boolean; chatShown: boolean; middleShown: boolean
  /** Width a frame draws beside the shown consultation, inside its pane (the destination frame's consultation list). */
  chatAside?: number
  /**
   * The list column's minimum for the place shown in it (a destination's `listMin`, e.g. 受け箱): drawn at least this
   * wide, above the saved size, while the window has room; a smaller window still takes it down to the column's own min.
   */
  listMin?: number
}

/**
 * 2: the consultation has the fixed width, the side the rest (1: the side was fixed). A tree added
 * later (`middle`, B2) is optional within a version: missing → its first look; an app that does not
 * know it reads the others unchanged. A new version is for a tree whose meaning changes.
 */
export const LAYOUT_VERSION = 2

/** The middle (open files and records) never gets narrower than this while the window has room. */
export const MIDDLE_MIN = 360
/** The middle's tabs (and a few lines of the document under them) keep this height above the bottom panel. */
export const TABS_MIN_HEIGHT = 160
const LEFT_MAX = 720
const LEFT_MAX_SHARE = 0.5
// What the window spends besides the panes: a divider (ResizeHandle, w-1) and a hidden pane's strip (w-6).
const DIVIDER = 4
const STRIP = 24

export const PANE_LIMITS: Readonly<Record<string, PaneLimits>> = {
  // The side (left column + middle) takes what the consultation leaves; with a wide left tab it is all left column.
  side: { min: 300 },
  chat: { min: 280, collapseAfter: 60 },
  // min: the five standard left tabs fit stacked (icon over an 11 px name) without scrolling.
  fileTree: { min: 200, max: LEFT_MAX },
  // min: the panel's heading and two rows.
  bottom: { min: 120 },
  tabs: { min: TABS_MIN_HEIGHT },
}

/** `hidden` with `paneId` shown or hidden (toggled when `shown` is not given); the same set when nothing changes. */
export function withPaneShown(hidden: ReadonlySet<string>, paneId: string, shown = hidden.has(paneId)): ReadonlySet<string> {
  if (shown === !hidden.has(paneId)) return hidden
  const next = new Set(hidden)
  if (shown) next.delete(paneId)
  else next.add(paneId)
  return next
}

const pane = (id: string): PaneNode => ({ type: 'pane', id })

/**
 * The look of a first start, of 「いつもの形に戻す」 and of a double-clicked divider (that pane only):
 * version 1's first look (the side = window − 420, so 416 px of consultation after the divider).
 */
export const DEFAULT_LAYOUT: WorkspaceLayout = {
  screen: { type: 'split', id: 'screen', direction: 'row', children: [pane('side'), pane('chat')], sizes: [null, 416] },
  files: { type: 'split', id: 'files', direction: 'row', children: [pane('fileTree'), pane('editor')], sizes: [260, null] },
  middle: { type: 'split', id: 'middle', direction: 'column', children: [pane('tabs'), pane('bottom')], sizes: [null, 260] },
}

export function paneSize(split: SplitNode, paneId: string): number | null {
  const index = split.children.findIndex(child => child.id === paneId)
  return index < 0 ? null : split.sizes[index]
}

export function withPaneSize(split: SplitNode, paneId: string, size: number): SplitNode {
  const index = split.children.findIndex(child => child.id === paneId)
  if (index < 0 || split.sizes[index] === size) return split
  return { ...split, sizes: split.sizes.map((s, i) => (i === index ? size : s)) }
}

/**
 * The pane a divider resizes: the fixed-size one beside it, and whether the
 * pointer offset grows it (it is before the divider) or shrinks it (after).
 */
export function resizedBy(split: SplitNode, dividerIndex: number): { paneId: string; sign: 1 | -1 } | null {
  const before = split.children[dividerIndex]
  const after = split.children[dividerIndex + 1]
  if (before && split.sizes[dividerIndex] != null) return { paneId: before.id, sign: 1 }
  if (after && split.sizes[dividerIndex + 1] != null) return { paneId: after.id, sign: -1 }
  return null
}

const leftMax = (windowWidth: number) =>
  Math.max(PANE_LIMITS.fileTree.min!, Math.min(LEFT_MAX, Math.floor(windowWidth * LEFT_MAX_SHARE)))
/** The narrowest the left column is drawn for the place it shows (never above its widest in this window). */
const listMin = (windowWidth: number, view: PaneView) =>
  Math.min(leftMax(windowWidth), Math.max(PANE_LIMITS.fileTree.min!, view.listMin ?? 0))

/** Room the side needs besides a shown left column: the middle's minimum, or the side's with a wide left tab. */
const sideNeed = (view: PaneView) => (view.middleShown ? MIDDLE_MIN : PANE_LIMITS.side.min!)
/** The window's width taken by the left column (its divider or strip included) when the middle is beside it. */
const leftRoom = (fileTree: number, view: PaneView) => (!view.middleShown ? 0 : view.leftShown ? fileTree + DIVIDER : STRIP)
const chatRoom = (chat: number, view: PaneView) => (view.chatShown ? chat + (view.chatAside ?? 0) + DIVIDER : STRIP)
/** The bottom panel's tallest in a middle this high (unknown height: no limit but its own). */
const bottomMax = (middleHeight: number | undefined) =>
  middleHeight !== undefined && Number.isFinite(middleHeight) && middleHeight > 0
    ? Math.max(PANE_LIMITS.bottom.min!, middleHeight - TABS_MIN_HEIGHT - DIVIDER)
    : Number.POSITIVE_INFINITY

/**
 * The sizes drawn in a window this wide: the saved ones within the limits, the left column at most
 * half the window, and, when the panes do not fit, the consultation then the left column made
 * smaller (never below their minimums) so the middle keeps MIDDLE_MIN; the bottom panel no taller
 * than leaves the middle's tabs TABS_MIN_HEIGHT of a middle `middleHeight` high. Never written back.
 */
export function fitLayout(layout: WorkspaceLayout, windowWidth: number, view: PaneView, middleHeight?: number): WorkspaceLayout {
  const bottomSaved = paneSize(layout.middle, 'bottom') ?? PANE_LIMITS.bottom.min!
  const middle = withPaneSize(layout.middle, 'bottom', clampWidth(bottomSaved, PANE_LIMITS.bottom.min!, bottomMax(middleHeight)))
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return { ...layout, middle }
  const chatMin = PANE_LIMITS.chat.min!
  const treeMin = PANE_LIMITS.fileTree.min!
  let chat = Math.max(chatMin, paneSize(layout.screen, 'chat') ?? chatMin)
  let tree = clampWidth(paneSize(layout.files, 'fileTree') ?? treeMin, listMin(windowWidth, view), leftMax(windowWidth))
  let over = leftRoom(tree, view) + chatRoom(chat, view) + sideNeed(view) - windowWidth
  if (over > 0 && view.chatShown) {
    const smaller = Math.max(chatMin, chat - over)
    over -= chat - smaller
    chat = smaller
  }
  if (over > 0 && view.leftShown && view.middleShown) tree = Math.max(treeMin, tree - over)
  return { screen: withPaneSize(layout.screen, 'chat', chat), files: withPaneSize(layout.files, 'fileTree', tree), middle }
}

/** The width left over in this window once every pane of `shown` (from `fitLayout`) and the middle's minimum are counted. */
export function spareWidth(shown: WorkspaceLayout, windowWidth: number, view: PaneView): number {
  return windowWidth - leftRoom(paneSize(shown.files, 'fileTree') ?? 0, view) - chatRoom(paneSize(shown.screen, 'chat') ?? 0, view) - sideNeed(view)
}

/**
 * How far a pane may be dragged in this window, given what the others show now (`shown`, from
 * `fitLayout`): dragging one divider never moves another pane, the middle keeps MIDDLE_MIN, and its
 * tabs keep TABS_MIN_HEIGHT over the bottom panel.
 */
export function paneRange(paneId: string, shown: WorkspaceLayout, windowWidth: number, view: PaneView, middleHeight?: number): { min: number; max: number } {
  const min = PANE_LIMITS[paneId]?.min ?? 0
  if (paneId === 'bottom') return { min, max: bottomMax(middleHeight) }
  if (paneId === 'fileTree') {
    const room = windowWidth - chatRoom(paneSize(shown.screen, 'chat') ?? 0, view) - MIDDLE_MIN - DIVIDER
    const max = Math.max(min, Math.min(leftMax(windowWidth), room))
    // A place's own minimum holds for a drag too, as far as the window lets the column be that wide.
    return { min: Math.min(max, listMin(windowWidth, view)), max }
  }
  if (paneId === 'chat') {
    const room = windowWidth - leftRoom(paneSize(shown.files, 'fileTree') ?? 0, view) - sideNeed(view) - DIVIDER - (view.chatAside ?? 0)
    return { min, max: Math.max(min, room) }
  }
  return { min, max: Math.max(min, PANE_LIMITS[paneId]?.max ?? windowWidth) }
}

/**
 * What is saved after the member sets one pane's size: the sizes drawn now (`drawn`, from
 * `fitLayout`) with that pane changed, so a pane drawn smaller than saved stays as drawn and one
 * divider never moves another. A pane drawn wider than saved (the list column under a place's
 * `listMin`) keeps its saved size: another place shows it as the member left it. `saved` itself when nothing changes.
 */
export function layoutAfterResize(saved: WorkspaceLayout, drawn: WorkspaceLayout, splitId: SplitId, paneId: string, size: number): WorkspaceLayout {
  const kept = (id: SplitId): SplitNode => ({ ...drawn[id], sizes: drawn[id].sizes.map((s, i) => {
    const before = saved[id].sizes[i]
    return s != null && before != null ? Math.min(s, before) : s
  }) })
  const next: WorkspaceLayout = { screen: kept('screen'), files: kept('files'), middle: kept('middle') }
  next[splitId] = withPaneSize(next[splitId], paneId, size)
  const same = (a: SplitNode, b: SplitNode) => a.sizes.every((s, i) => s === b.sizes[i])
  return same(next.screen, saved.screen) && same(next.files, saved.files) && same(next.middle, saved.middle) ? saved : next
}

/**
 * Size for a drag `offset` px (already signed: positive grows the pane) from its `startSize`,
 * within `range`; `collapse` when the pane was dragged far enough under its min to hide it.
 */
export function dragPane(paneId: string, startSize: number, offset: number, range: { min: number; max: number }): { size: number; collapse: boolean } {
  const collapseAfter = PANE_LIMITS[paneId]?.collapseAfter
  const { width, collapse } = collapsingDrag(startSize, offset, { ...range, collapseAfter: collapseAfter ?? Number.POSITIVE_INFINITY })
  return { size: width, collapse }
}

/** Saved sizes laid onto `fallback`: same shape or nothing, each size within its static limits. */
function restoreSizes(fallback: SplitNode, saved: unknown): SplitNode {
  if (!saved || typeof saved !== 'object') return fallback
  const node = saved as Partial<SplitNode>
  if (node.type !== 'split' || node.id !== fallback.id || node.direction !== fallback.direction) return fallback
  if (!Array.isArray(node.children) || !Array.isArray(node.sizes)) return fallback
  if (node.children.length !== fallback.children.length || node.sizes.length !== fallback.sizes.length) return fallback
  const sameLeaves = fallback.children.every((child, i) => {
    const other = node.children![i] as Partial<LayoutNode> | undefined
    return other?.type === child.type && other?.id === child.id
  })
  if (!sameLeaves) return fallback
  const sizes = fallback.sizes.map((size, i) => {
    const value = node.sizes![i]
    if (size == null || typeof value !== 'number' || !Number.isFinite(value)) return size
    const limits = PANE_LIMITS[fallback.children[i].id] ?? {}
    return clampWidth(value, limits.min ?? 0, limits.max ?? Number.POSITIVE_INFINITY)
  })
  return { ...fallback, sizes }
}

// Version 1's screen split: the side had the fixed width, the consultation the rest.
const V1_SCREEN: SplitNode = { ...DEFAULT_LAYOUT.screen, sizes: [550, null] }

/**
 * Version 1's screen read as version 2: the consultation keeps the width it had in this window
 * (window − side − divider), so the screen looks as it did; without a window, the default.
 */
function screenFromV1(saved: unknown, windowWidth: number | undefined): SplitNode {
  const v1 = restoreSizes(V1_SCREEN, saved)
  const raw = (saved as { sizes?: unknown[] } | null)?.sizes?.[0]
  const side = v1 === V1_SCREEN || typeof raw !== 'number' || !Number.isFinite(raw) ? null : v1.sizes[0]
  if (side == null || windowWidth === undefined || !Number.isFinite(windowWidth) || windowWidth <= 0) return DEFAULT_LAYOUT.screen
  return withPaneSize(DEFAULT_LAYOUT.screen, 'chat', Math.max(PANE_LIMITS.chat.min!, Math.round(windowWidth - side - DIVIDER)))
}

/**
 * What a company saved (version 2, or version 1 read for a window `windowWidth` wide), or the
 * first look when nothing usable was saved. Each split is used on its own when its shape matches.
 */
export function parseLayout(raw: string | null, windowWidth?: number): WorkspaceLayout {
  if (!raw) return DEFAULT_LAYOUT
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; trees?: Record<string, unknown> } | null
    if (!parsed || !parsed.trees || typeof parsed.trees !== 'object') return DEFAULT_LAYOUT
    if (parsed.version === 1) {
      return { screen: screenFromV1(parsed.trees.screen, windowWidth), files: restoreSizes(DEFAULT_LAYOUT.files, parsed.trees.files), middle: DEFAULT_LAYOUT.middle }
    }
    if (parsed.version !== LAYOUT_VERSION) return DEFAULT_LAYOUT
    return {
      screen: restoreSizes(DEFAULT_LAYOUT.screen, parsed.trees.screen),
      files: restoreSizes(DEFAULT_LAYOUT.files, parsed.trees.files),
      middle: restoreSizes(DEFAULT_LAYOUT.middle, parsed.trees.middle),
    }
  } catch {
    return DEFAULT_LAYOUT
  }
}

export function serializeLayout(layout: WorkspaceLayout): string {
  return JSON.stringify({ version: LAYOUT_VERSION, trees: layout })
}

/**
 * Where a frame keeps its sizes (per company, in localStorage) and how wide its fixed parts beside
 * the split tree are: the classic frame's `layout:<id>`, the destination frame's own key.
 */
export interface LayoutStorage {
  key: (companyId: string) => string
  parse: (raw: string | null, windowWidth: number) => WorkspaceLayout
  serialize: (layout: WorkspaceLayout) => string
  /** Width the frame spends beside the split tree (the destination strip); the size rules apply to the rest. */
  reservedWidth: number
  /**
   * Width the frame draws beside the consultation in its pane (`PaneView.chatAside`), decided from the sizes fitted
   * without it (`fitted`) in a split tree `width` wide: 0 or absent = nothing beside it.
   */
  chatAside?: (fitted: WorkspaceLayout, width: number, view: PaneView) => number
}

export const CLASSIC_LAYOUT_STORAGE: LayoutStorage = {
  key: companyId => `layout:${companyId}`, parse: parseLayout, serialize: serializeLayout, reservedWidth: 0,
}

/** The divider's size as the member reads it while dragging: 「340px（画面の 27%）」, a height 「260px（画面の高さの 33%）」. */
export function sizeText(size: number, windowSize: number, dimension: 'width' | 'height' = 'width'): string {
  const share = windowSize > 0 ? Math.round((size / windowSize) * 100) : 0
  return `${Math.round(size)}px（画面の${dimension === 'height' ? '高さの' : ''} ${share}%）`
}
