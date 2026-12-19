/**
 * Every screen of the plugin, in every place the app shows it (tab, each record section on the sample's
 * records, file actions): it loads in the app's frame, gets its bridge, and runs without a console error,
 * a CSP refusal, a request leaving the machine or a call the bridge refuses as not this screen's.
 * `acb-kit test-ui` runs it for every plugin; the plugin repository's CI requires it to pass before merge.
 */
import { expect, pluginUnderTest, test } from './fixtures'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'

const { dir, data } = pluginUnderTest()
const slots = slotsOf(loadPlugin(dir, data))

test('the plugin has a screen to test', () => {
  expect(slots.length, 'plugin.yaml の ui に画面がありません').toBeGreaterThan(0)
})

for (const slot of slots) {
  test(`${slot.label}: loads and calls the bridge cleanly`, async ({ kit }) => {
    await kit.open(slot.id)
    await kit.settle()
    expect(kit.calls().length, '画面が橋を一度も呼びませんでした（acb-bridge.js を読み込んでいますか）').toBeGreaterThan(0)
    expect(kit.problems()).toEqual([])
  })
}
