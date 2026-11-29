import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONSULTATION_LIST_WIDTH, DESTINATION_LAYOUT_STORAGE, DESTINATION_STRIP_WIDTH, consultationListOpen, consultationListPlacement, parseDestinationLayout,
  serializeDestinationLayout,
} from './destinationLayout'
import { CLASSIC_LAYOUT_STORAGE, DEFAULT_LAYOUT, MIDDLE_MIN, fitLayout, layoutAfterResize, paneRange, paneSize, serializeLayout, withPaneSize, type PaneView } from './layoutTree'

const ALL: PaneView = { leftShown: true, chatShown: true, middleShown: true }
const DIVIDER = 4
/** What the destination frame draws in a window this wide: the strip, then the split tree in the rest. */
const drawn = (layout = DEFAULT_LAYOUT, window: number, view = ALL) => fitLayout(layout, window - DESTINATION_LAYOUT_STORAGE.reservedWidth, view)
const middleOf = (window: number, layout: ReturnType<typeof drawn>) =>
  window - DESTINATION_STRIP_WIDTH - paneSize(layout.files, 'fileTree')! - DIVIDER - DIVIDER - paneSize(layout.screen, 'chat')!

test('the new frame keeps its sizes under its own key, never the classic layout:<id> one (switching back shows the old layout)', () => {
  assert.equal(DESTINATION_LAYOUT_STORAGE.key('c1'), 'frameLayout:c1')
  assert.notEqual(DESTINATION_LAYOUT_STORAGE.key('c1'), CLASSIC_LAYOUT_STORAGE.key('c1'))
  // A classic entry read by the new frame (or a copy under its key) is not taken as its sizes.
  const classic = serializeLayout({ ...DEFAULT_LAYOUT, screen: withPaneSize(DEFAULT_LAYOUT.screen, 'chat', 600) })
  assert.deepEqual(parseDestinationLayout(classic), DEFAULT_LAYOUT)
})

test('the list column and the consultation the member set come back after a restart', () => {
  const set = { ...DEFAULT_LAYOUT, files: withPaneSize(DEFAULT_LAYOUT.files, 'fileTree', 320), screen: withPaneSize(DEFAULT_LAYOUT.screen, 'chat', 500) }
  const back = parseDestinationLayout(serializeDestinationLayout(set))
  assert.equal(paneSize(back.files, 'fileTree'), 320)
  assert.equal(paneSize(back.screen, 'chat'), 500)
})

test('what was saved is stale input: unreadable or out of range comes back as the first look or within the limits', () => {
  for (const raw of [null, '', '{', 'null', '{"version":2,"list":300}', '{"version":1,"list":"wide"}']) {
    assert.deepEqual(parseDestinationLayout(raw), DEFAULT_LAYOUT, String(raw))
  }
  const clamped = parseDestinationLayout('{"version":1,"list":10,"chat":-5}')
  assert.equal(paneSize(clamped.files, 'fileTree'), 200)
  assert.equal(paneSize(clamped.screen, 'chat'), 280)
})

test('beside the fixed strip the middle keeps 360 px: a smaller window takes the room from the consultation first', () => {
  const wide = { ...DEFAULT_LAYOUT, screen: withPaneSize(DEFAULT_LAYOUT.screen, 'chat', 700) }
  for (const window of [1280, 1100, 1000]) {
    const layout = drawn(wide, window)
    assert.ok(middleOf(window, layout) >= MIDDLE_MIN, `${window}: middle ${middleOf(window, layout)}`)
  }
  // 1000: 80 strip + 260 list + 8 dividers + 360 middle leaves 292 of consultation.
  assert.equal(paneSize(drawn(wide, 1000).screen, 'chat'), 1000 - DESTINATION_STRIP_WIDTH - 260 - 8 - MIDDLE_MIN)
})

test('dragging the list column stops where the middle would go under 360 px beside the strip', () => {
  const window = 1280
  const shown = drawn(DEFAULT_LAYOUT, window)
  const { max } = paneRange('fileTree', shown, window - DESTINATION_STRIP_WIDTH, ALL)
  const after = layoutAfterResize(DEFAULT_LAYOUT, shown, 'files', 'fileTree', max)
  assert.equal(middleOf(window, drawn(after, window)), MIDDLE_MIN)
})

// The consultation list (UX stage 5 S4, decisions 21・22 #5 and #12): beside the conversation from 1600 px, over it
// below; when the middle would go under its minimum, the list folds before any pane is made smaller.
const placementIn = (window: number, layout = DEFAULT_LAYOUT, view = ALL) =>
  consultationListPlacement(drawn(layout, window, view), window - DESTINATION_STRIP_WIDTH, view)
const asideIn = (window: number, layout = DEFAULT_LAYOUT, view = ALL) =>
  DESTINATION_LAYOUT_STORAGE.chatAside!(drawn(layout, window, view), window - DESTINATION_STRIP_WIDTH, view)

test('the consultation list sits beside the conversation from a 1600 px window, over it in a narrower one', () => {
  assert.equal(placementIn(1600), 'beside')
  assert.equal(placementIn(1599), 'over')
  assert.equal(placementIn(1280), 'over')
  assert.equal(asideIn(1600), CONSULTATION_LIST_WIDTH)
  assert.equal(asideIn(1599), 0)
})

test('a middle that would get too narrow folds the list first: beside only while the middle keeps its minimum with the list', () => {
  // left 400 + chat 700: the middle keeps 360 with the list beside only from 80 + 404 + 704 + 256 + 360 = 1804 px.
  const wide = { ...DEFAULT_LAYOUT, files: withPaneSize(DEFAULT_LAYOUT.files, 'fileTree', 400), screen: withPaneSize(DEFAULT_LAYOUT.screen, 'chat', 700) }
  assert.equal(placementIn(1804, wide), 'beside')
  assert.equal(placementIn(1803, wide), 'over')
  // Folded, the panes keep the sizes the member chose (nothing is made smaller yet) and the middle gets the room.
  const folded = drawn(wide, 1803)
  assert.equal(paneSize(folded.screen, 'chat'), 700)
  assert.equal(paneSize(folded.files, 'fileTree'), 400)
  assert.ok(middleOf(1803, folded) >= MIDDLE_MIN)
  // Beside, the middle has at least its minimum after the list is drawn.
  const beside = fitLayout(wide, 1804 - DESTINATION_STRIP_WIDTH, { ...ALL, chatAside: CONSULTATION_LIST_WIDTH })
  assert.equal(middleOf(1804, beside) - CONSULTATION_LIST_WIDTH, MIDDLE_MIN)
})

test('no list beside a hidden consultation; a wide destination (Skill) needs only the side’s minimum', () => {
  assert.equal(placementIn(2400, DEFAULT_LAYOUT, { ...ALL, chatShown: false }), 'over')
  const big = { ...DEFAULT_LAYOUT, screen: withPaneSize(DEFAULT_LAYOUT.screen, 'chat', 900) }
  // 80 + 264 + 904 + 256 + 360 = 1864 with the middle shown; a wide destination covers it (side minimum 300, no left room).
  assert.equal(placementIn(1700, big), 'over')
  assert.equal(placementIn(1700, big, { ...ALL, middleShown: false }), 'beside')
})

const withLayoutChat = (layout: ReturnType<typeof drawn>, chat: number) => ({ ...layout, screen: withPaneSize(layout.screen, 'chat', chat) })

test('with the list beside, a drag of the consultation or the list column stops where the middle keeps its minimum', () => {
  const window = 1700
  const view = { ...ALL, chatAside: CONSULTATION_LIST_WIDTH }
  const shown = fitLayout(DEFAULT_LAYOUT, window - DESTINATION_STRIP_WIDTH, view)
  const chatMax = paneRange('chat', shown, window - DESTINATION_STRIP_WIDTH, view).max
  const treeMax = paneRange('fileTree', shown, window - DESTINATION_STRIP_WIDTH, view).max
  assert.equal(middleOf(window, withLayoutChat(shown, chatMax)) - CONSULTATION_LIST_WIDTH, MIDDLE_MIN)
  assert.equal(middleOf(window, { ...shown, files: withPaneSize(shown.files, 'fileTree', treeMax) }) - CONSULTATION_LIST_WIDTH, MIDDLE_MIN)
  // So a drag never makes the list fold under the pointer: at the drag's end it still fits beside.
  assert.equal(consultationListPlacement(withLayoutChat(shown, chatMax), window - DESTINATION_STRIP_WIDTH, ALL), 'beside')
})

test('the list opens when it comes beside and folds when it goes over; within one placement the member’s choice holds', () => {
  assert.equal(consultationListOpen(null, 'beside'), true)
  assert.equal(consultationListOpen(null, 'over'), false)
  // A hand close beside, a hand open over: kept while the placement stays.
  assert.equal(consultationListOpen({ placement: 'beside', open: false }, 'beside'), false)
  assert.equal(consultationListOpen({ placement: 'over', open: true }, 'over'), true)
  // Another placement: its default, whatever was chosen before.
  assert.equal(consultationListOpen({ placement: 'beside', open: true }, 'over'), false)
  assert.equal(consultationListOpen({ placement: 'over', open: false }, 'beside'), true)
})
