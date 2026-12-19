/**
 * このプラグインの画面のテスト（見本の会社の上、偽の橋で）。書き足して使います。
 * CI は本体を core/、このリポジトリを plugin/ に並べて取り出すので、道具箱の fixtures はその並びで読みます。
 * 手元でも同じ並びにしてください（README「手元で動かす」）。
 */
import { expect, strayEmptyValues, test } from '../../../core/plugin-kit/ui-test/fixtures'

test('最初の画面が開き、橋に断られず、「null」などを出さない', async ({ kit }) => {
  const frame = await kit.open(kit.slots[0].id)
  await kit.settle()
  expect(kit.problems()).toEqual([])
  expect(strayEmptyValues(await frame.locator('body').innerText())).toEqual([])
})
