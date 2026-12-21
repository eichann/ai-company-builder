/** The sample's one screen from end to end: look only at what is not clear, put it right, and say OK once. */
import { expect, strayEmptyValues, test, type Kit } from '../../ui-test/fixtures'

const open = async (kit: Kit) => { const f = await kit.open('社内の声'); await expect(f.locator('.acb-ui-batch')).toBeVisible(); return f }
type Frame = Awaited<ReturnType<typeof open>>
const go = (f: Frame) => f.locator('.acb-ui-batch > .acb-row button').first()
const proposals = (f: Frame) => f.locator('.acb-ui-batch tbody tr[data-record]')
const put = async (f: Frame, field: string, option: string) => {
  await f.getByRole('button', { name: new RegExp(`^${field}`) }).click()
  await f.getByLabel(field, { exact: true }).selectOption({ label: option })
}

test('はっきりしない物だけが見えていて、空の1件を残したまま、まとめて1回で決められる', async ({ kit }) => {
  const f = await open(kit)
  await expect(f.getByText('AI の案が 10件できています。見てほしい物は 3件、はっきりしている物は 7件です。')).toBeVisible()
  await expect(proposals(f)).toHaveCount(3)
  // The AI called this one clear; its day has passed, and the screen saw that by itself.
  await expect(proposals(f).filter({ hasText: '倉庫の鍵' })).toContainText('返事の期限が過ぎている')
  // Nothing the person has not looked at goes with the one OK.
  await expect(go(f)).toHaveText('7件を決める（3件はまだ）')
  await f.getByLabel('倉庫の鍵を入れる').check()
  await expect(go(f)).toHaveText('8件を決める（2件はまだ）')
  await put(f, '行事の知らせと部屋の受け持つ係', '広報係')
  await expect(go(f)).toHaveText('9件を決める（1件はまだ）')
  await go(f).click()
  await expect(f.getByRole('dialog').getByRole('listitem')).toHaveCount(9)
  await f.getByRole('dialog').getByRole('button', { name: '9件を決める' }).click()
  await expect(f.locator('.acb-ui-batch-said')).toHaveText('済んだ物 9件・まだの物 1件')
  // The line above and the button below say the same.
  await expect(f.getByText('AI の案が 1件できています。見てほしい物は 1件、はっきりしている物は 0件です。')).toBeVisible()
  await expect(f.locator('.acb-ui-batch-aside')).toHaveText('済んだ物 7件を見る')
  await expect(f.getByText('この1か月、AI の案のまま決まった物 11件・直した物 2件')).toBeVisible()
  const calls = kit.calls().filter(c => c.op === 'records.act')
  expect(calls.length).toBe(9)
  expect(calls.every(c => c.ok)).toBe(true)
  expect(kit.problems()).toEqual([])
  expect(strayEmptyValues(await f.locator('body').innerText())).toEqual([])
})

test('決まった声は、返事をしたら進み、表のままコピーできる', async ({ kit }) => {
  const f = await open(kit)
  await expect(f.getByText('この1か月、AI の案のまま決まった物 3件・直した物 1件')).toBeVisible()
  await expect(f.locator('tr[data-record="voice-000014"] [data-cell="right"]')).toHaveText('受け持つ係・返事の期限')
  await f.getByRole('button', { name: '掲示板の場所に返事をした' }).click()
  await expect(f.locator('tr[data-record="voice-000014"] [data-cell="state"]')).toHaveText('返事をした')
  await f.getByRole('button', { name: '表をコピー' }).click()
  await expect(f.getByText('4行をコピーしました')).toBeVisible()
})

test('見てほしい訳：AI がはっきりしていると言っても、空・一覧にない・期限が過ぎた物は見てもらう', async ({ kit, page }) => {
  await open(kit)
  const why = await page.frames().find(x => x !== page.mainFrame())!.evaluate(() => {
    const clear = { ai_category: 'request', ai_section: 'facility', ai_due: '2026-12-22' }
    const { reasonsToLook } = (window as unknown as { voices: { reasonsToLook(v: unknown, today: string): string[] } }).voices
    return [{}, { ai_section: null }, { ai_category: 'constructor' }, { ai_due: '2026-12-21' }, { ai_unclear: '分かりません' }].map(change => reasonsToLook({ fields: { ...clear, ...change } }, '2026-12-22'))
  })
  expect(why).toEqual([[], ['受け持つ係が空'], ['分け方が一覧にない'], ['返事の期限が過ぎている'], ['分かりません']])
})
