/** The visit sample's screen: waiting for an answer, and that the day is its assignee's to fix. */
import { expect, strayEmptyValues, test } from '../../ui-test/fixtures'

test('返信が来た事にすると下見に「始まる手順」が出る。日が無かった返信は、担当が別の日を選んで決める', async ({ kit, page }) => {
  const f = await kit.open('訪問の日')
  const card = f.locator('.acb-ui-card')
  await expect(card).toContainText('返信に日がありませんでした')
  await expect(card.getByRole('button', { name: 'この日に決める' })).toHaveCount(0)
  await expect(page.locator('#begun-box')).toBeHidden()
  await page.getByRole('button', { name: '「見本ホール」に返信が来た' }).click()
  await expect(page.locator('#begun')).toHaveText('森（見本）の AI が「希望の日を書き出す」を始めます：「見本ホール」のメールに返信が届きました')
  await card.getByRole('button', { name: '別の日に決める' }).click()
  await f.locator('dialog').getByRole('button', { name: '決める' }).click()
  await expect(f.locator('dialog')).toContainText('日を選んでください')
  await f.locator('dialog').getByLabel('訪問の日').fill('2027-01-14')
  await f.locator('dialog').getByRole('button', { name: '決める' }).click()
  await expect(card).toContainText('1月14日')
  await expect(page.getByRole('button', { name: '「見本スタジオ」に返信が来た' })).toHaveCount(0)
  expect(kit.problems()).toEqual([])
  expect(strayEmptyValues(await f.locator('body').innerText())).toEqual([])
})

test('担当でない人には、押せる物は［記録を開く］だけ', async ({ kit, page }) => {
  const f = await kit.open('訪問の日')
  await page.locator('#viewer').selectOption('u-ueda')
  await expect(f.locator('.acb-ui-card').getByRole('button')).toHaveText(['記録を開く'])
  expect(kit.problems()).toEqual([])
})
