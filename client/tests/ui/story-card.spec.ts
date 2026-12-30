// A 「仕事の説明」's card (features/work-story/StoryCard): one press for what stands on the page, and what is said after it.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const pressed = (page: Page) => page.evaluate(() => (window as unknown as { pressed: Array<Record<string, unknown>> }).pressed)
const shown = (page: Page) => page.locator('[data-story-shown]')
/** A press meant for what is shown: once it has been in sight for its second. */
async function press(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true })
  await expect(button).not.toHaveAttribute('aria-disabled', 'true')
  await button.click()
}

test('handed over in one press, to a person or to a group with whom of it looks; the next time knows whom', async ({ page }) => {
  const errors = await openPreview(page, 'story-card', { at: 'first' })
  await expect(shown(page)).toHaveText('書きかけ（見えるのは、あなただけです）')
  // Nobody is let in before the first is handed over: they would read a title it may not end with.
  await expect(page.getByRole('button', { name: '見る人を足す' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '渡す', exact: true })).toBeDisabled()
  await page.getByLabel('渡す相手').selectOption({ label: '佐藤さん' })
  await expect(page.getByText('佐藤さんと、いま見られる人みんなに見えます。渡すと、取り消せません。')).toBeVisible()
  await page.getByLabel('渡す相手').selectOption({ label: '仕組みを作る人' })
  await expect(page.getByText('仕組みを作る人に入っている人（後から入った人も）と、いま見られる人みんなに見えます。渡すと、取り消せません。')).toBeVisible()
  await expect(page.getByRole('button', { name: '渡す', exact: true })).toBeDisabled()
  await page.getByLabel('見る担当').selectOption({ label: '佐藤さん' })
  await press(page, '仕組みを作る人に渡す')
  await expect(page.getByRole('status').first()).toHaveText('仕組みを作る人に渡しました。やることが届いています。')
  await expect(shown(page)).toContainText('1版・今の仕事・田中さん')
  await expect(page.getByRole('button', { name: '見る人を足す' })).toBeVisible()
  // The page around it is read again: its title, and who sees it.
  expect(await page.evaluate(() => (window as unknown as { changes: number }).changes)).toBe(1)
  expect(await pressed(page)).toMatchObject([{ kind: 'handOver', hash: 'done', of: { rev: 3 }, recordVersion: 4, assignee: 'u-sato', to: { type: 'group', id: 'g-make' } }])
  expectNoPageErrors(errors)
})

test('a proposal stands before and after, and one press takes it', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'proposed' })
  await expect(shown(page)).toContainText('2版・提案・佐藤さん')
  await expect(page.locator('canvas')).toHaveCount(2)
  await expect(page.getByText('見られる人みんなに見えます。取り消せません。')).toBeVisible()
  await press(page, 'これでお願いする')
  await expect(page.getByText('今の仕事の説明になりました。佐藤さんにやることが届いています。')).toBeVisible()
  await expect(shown(page)).toContainText('3版・今の仕事')
})

test('writing on does not hide a proposal that came, and an earlier version is read without a press on it', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'both' })
  await expect(page.getByText('佐藤さんから提案が届いています。')).toBeVisible()
  await expect(page.getByRole('button', { name: '佐藤さんに渡す' })).toBeVisible()
  await page.getByRole('button', { name: '見る', exact: true }).click()
  await expect(page.getByRole('button', { name: 'これでお願いする' })).toBeVisible()
  await page.getByRole('button', { name: 'これまでの版' }).click()
  await page.getByRole('button', { name: '1版・今の仕事・田中さん' }).click()
  await expect(shown(page)).toContainText('1版')
  await expect(page.getByRole('button', { name: 'これでお願いする' })).toHaveCount(0)
  await expect(page.getByLabel('渡す相手')).toHaveCount(0)
})

test('with no answer nothing is said to have gone, and pressing again is the same press', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'proposing', answer: 'none' })
  await press(page, '田中さんに提案する')
  await expect(page.getByRole('alert')).toHaveText('届いたか分かりませんでした。下は、いまの状態です。')
  await press(page, '田中さんに提案する')
  await expect.poll(async () => (await pressed(page)).length).toBe(2)
  const [first, second] = await pressed(page)
  expect(second.requestId).toBe(first.requestId)
})

test('answered, a press is over: the same to the same person later is another one', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'handed' })
  for (const n of [1, 2]) {
    await page.getByRole('button', { name: 'ほかの人にも渡す' }).click()
    await page.getByLabel('渡す相手').selectOption({ label: '鈴木さん' })
    await press(page, '鈴木さんに渡す')
    await expect.poll(async () => (await pressed(page)).length).toBe(n)
    await expect(page.getByLabel('渡す相手')).toHaveCount(0)
  }
  const [first, second] = await pressed(page)
  expect(second.requestId).not.toBe(first.requestId)
})

test('a draft from before the work changed says what it lacks, beside no comparison, and leads to the work now and back', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'behind' })
  const line = page.locator('[data-story-behind]')
  await expect(line).toContainText('この書きかけは、今の仕事（2版）が変わる前の版から書いたものです。変わった所が入っていないことがあります。渡すと、置き換わります。')
  await expect(page.locator('canvas')).toHaveCount(1)
  await line.getByRole('button', { name: '今の仕事を見る' }).click()
  await expect(shown(page)).toContainText('2版・今の仕事')
  await expect(line).toHaveCount(0)
  await page.getByRole('button', { name: '一番新しいものに戻る' }).click()
  await expect(line).toBeVisible()
})

test('names not read yet are not said to have left the company, and the proposal still goes', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'proposing', members: 'none' })
  await expect(page.getByRole('button', { name: /に提案する$/ })).toBeVisible()
  await expect(page.getByText(/会社を抜けた|会社にいない/)).toHaveCount(0)
})

test('how the work is now goes to one more person as it is, by anyone who sees it', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'handed', me: 'u-sato' })
  await expect(page.getByLabel('渡す相手')).toHaveCount(0)
  await page.getByRole('button', { name: 'ほかの人にも渡す' }).click()
  await page.getByLabel('渡す相手').selectOption({ label: '鈴木さん' })
  await press(page, '鈴木さんに渡す')
  await expect(page.getByRole('status').first()).toHaveText('鈴木さんに渡しました。やることが届いています。')
  expect(await pressed(page)).toMatchObject([{ kind: 'handOver', of: { version: 1 }, hash: 'done', assignee: 'u-suzuki' }])
})

test('agreed to a proposal whose writer is off the list since: nobody is said to have been told', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'proposed', answer: 'untold' })
  await press(page, 'これでお願いする')
  await expect(page.getByRole('status').first()).toHaveText('今の仕事の説明になりました。佐藤さんは、もう見る人に入っていないので、お知らせは届きません。')
  await expect(page.getByText('やることが届いています')).toHaveCount(0)
})

test('once who told the work has left the company, a proposal has nobody to go to, and what is there still goes to one more', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'proposing', gone: 'u-tanaka' })
  await expect(page.getByText('話した人が会社を抜けたので、提案は送れません。変えたい時は、自分の説明を新しく始めてください。')).toBeVisible()
  await expect(page.getByRole('button', { name: /提案する|これでお願いする/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'これまでの版' }).click()
  await page.getByRole('button', { name: /^1版・今の仕事/ }).click()
  await page.getByRole('button', { name: 'ほかの人にも渡す' }).click()
  await page.getByLabel('渡す相手').selectOption({ label: '鈴木さん' })
  await press(page, '鈴木さんに渡す')
  await expect(page.getByRole('status').first()).toHaveText('鈴木さんに渡しました。やることが届いています。')
})

type Hooks = { hold(): null; letGo(): void; changed(): void; saveOver(): void }
const hook = (page: Page, name: keyof Hooks) => page.evaluate(n => { (window as unknown as Record<string, () => void>)[n]() }, name)

test('while the card reads itself anew, a press still goes and a version chosen is the one shown', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'both' })
  await expect(shown(page)).toContainText('書きかけ')
  await hook(page, 'hold')
  await hook(page, 'changed')
  await page.getByRole('button', { name: 'これまでの版' }).click()
  await page.getByRole('button', { name: '1版・今の仕事・田中さん' }).click()
  await hook(page, 'letGo')
  await expect(shown(page)).toContainText('1版')
  await page.getByRole('button', { name: '一番新しいものに戻る' }).click()
  await expect(shown(page)).toContainText('書きかけ')
  await hook(page, 'hold')
  await hook(page, 'changed')
  await press(page, '佐藤さんに渡す')
  expect(await pressed(page)).toEqual([])
  await hook(page, 'letGo')
  await expect(page.getByRole('status').first()).toHaveText('佐藤さんに渡しました。やることが届いています。')
})

test('the draft thrown away is the one that was asked about, not one saved over it meanwhile', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'both' })
  await page.getByRole('button', { name: '書きかけを消す' }).click()
  await hook(page, 'saveOver')
  await hook(page, 'changed')
  await page.waitForTimeout(200)
  await page.getByRole('alertdialog').getByRole('button', { name: '書きかけを消す' }).click()
  await expect.poll(() => pressed(page)).toMatchObject([{ kind: 'discard', rev: 3 }])
})

test('handed over, and the page could not be read after it: it says it went, and reads again when asked', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'both', answer: 'unread' })
  await press(page, '佐藤さんに渡す')
  await expect(page.getByRole('status')).toHaveText('佐藤さんに渡しました。やることが届いています。')
  await page.getByRole('button', { name: 'もう一度' }).click()
  await expect(shown(page)).toContainText('3版・今の仕事')
})

test('who told it keeps it as the work now, told no one is added; then it can go to others', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'first' })
  await page.getByLabel('渡す相手').selectOption({ label: '渡さない（今の仕事にする）' })
  await expect(page.getByText('この説明をいま見られる人には、この版も見えます。見る人は足しません。取り消せません。ほかの人には、後から渡せます。')).toBeVisible()
  await expect(page.getByText(/相手に見えます|みんなに見えます/)).toHaveCount(0)
  await press(page, '今の仕事として残す')
  await expect(page.getByRole('status').first()).toHaveText('今の仕事の説明として残しました。')
  await expect(shown(page)).toContainText('1版・今の仕事・田中さん')
  const [kept] = await pressed(page)
  expect(kept).toMatchObject({ kind: 'handOver', of: { rev: 3 }, assignee: 'u-tanaka' })
  expect(kept.to).toBeUndefined()
  await page.getByRole('button', { name: 'ほかの人に渡す', exact: true }).click()
  // It is theirs already: passed on as it is, there is nothing to keep.
  await expect(page.getByRole('option', { name: '渡さない（今の仕事にする）' })).toHaveCount(0)
  await page.getByLabel('渡す相手').selectOption({ label: '仕組みを作る人' })
  await page.getByLabel('見る担当').selectOption({ label: '自分' })
  await press(page, '仕組みを作る人に渡す')
  await expect(page.getByRole('status').first()).toHaveText('仕組みを作る人に渡しました。見る担当はあなたで、やることに入っています。')
})

test('only who told it is offered themselves', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'handed', me: 'u-sato' })
  await page.getByRole('button', { name: 'ほかの人にも渡す' }).click()
  await page.getByLabel('渡す相手').selectOption({ label: '仕組みを作る人' })
  await expect(page.getByRole('option', { name: /^自分/ })).toHaveCount(0)
})

test('alone in the company, keeping is chosen already: one press', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'first', members: 'me' })
  await press(page, '今の仕事として残す')
  await expect(page.getByRole('status').first()).toHaveText('今の仕事の説明として残しました。')
})

test('a draft from before the work changed says that keeping it replaces', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'behind' })
  await page.getByLabel('渡す相手').selectOption({ label: '渡さない（今の仕事にする）' })
  await expect(page.locator('[data-story-behind]')).toContainText('残すと、置き換わります。')
})

test('handed to someone already and written on: keeping says they see this version too', async ({ page }) => {
  await openPreview(page, 'story-card', { at: 'both' })
  await expect(shown(page)).toContainText('書きかけ')
  await page.getByLabel('渡す相手').selectOption({ label: '渡さない（今の仕事にする）' })
  await expect(page.getByText(/この説明をいま見られる人には、この版も見えます。.*取り消せません。/)).toBeVisible()
})
