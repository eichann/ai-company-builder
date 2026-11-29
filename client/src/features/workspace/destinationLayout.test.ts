import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DESTINATION_LAYOUT_STORAGE, DESTINATION_STRIP_WIDTH, parseDestinationLayout, serializeDestinationLayout } from './destinationLayout'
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
