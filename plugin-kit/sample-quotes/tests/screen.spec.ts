/** The quotes sample's screen: what is left to wait for, and that choosing is its assignee's. */
import { expect, strayEmptyValues, test } from '../../ui-test/fixtures'

test('残りの数が減り、全部済むと下見に「始まる手順」が出る。待たない相手も済みに数える', async ({ kit, page }) => {
  const f = await kit.open('相見積もり')
  const card = f.locator('.acb-ui-card')
  const shop = (name: string) => card.getByRole('listitem').filter({ hasText: name })
  await expect(card).toContainText('あと2社の返事を待っています')
  await shop('見本木工').getByRole('button', { name: '受け取った' }).click()
  await f.locator('dialog').getByRole('button', { name: 'この金額で入れる' }).click()
  await expect(f.locator('dialog')).toContainText('金額を入れてください')
  await f.locator('dialog').getByLabel('金額（円）').fill('310000')
  await f.locator('dialog').getByRole('button', { name: 'この金額で入れる' }).click()
  await expect(card).toContainText('あと1社の返事を待っています')
  await expect(page.locator('#begun-box')).toBeHidden()
  await shop('見本商店').getByRole('button', { name: '待たない' }).click()
  await expect(card).toContainText('全部済みました。AI が比べるのを待っています')
  await expect(page.locator('#begun')).toHaveText('森（見本）の AI が「見積もりを比べる」を始めます：「会議室のいす 20脚」の4件が全部済みました')
  await expect(f.getByRole('button', { name: /ここに決める/ })).toHaveCount(0)
  expect(kit.problems()).toEqual([])
  expect(strayEmptyValues(await f.locator('body').innerText())).toEqual([])
})

test('担当でない人には、押せる物は仕事の名前のボタンだけ', async ({ kit, page }) => {
  const f = await kit.open('相見積もり')
  await page.locator('#viewer').selectOption('u-ueda')
  await expect(f.locator('.acb-ui-card').getByRole('button')).toHaveText(['「会議室のいす 20脚」を開く'])
  expect(kit.problems()).toEqual([])
})
