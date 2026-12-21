// 「会議で分かったこと」 on a read meeting's card (tests/meetings-ui.tsx `?findings=…`). Guards: folded until opened, the
// minutes' words and who said them one press further; hiding one says at once that everyone of the meeting loses it, with
// ［元に戻す］; all are hidden only after a confirm and put back in one press; what someone else hid is a count and a name, not
// put back here; someone added later is shown no speaker, no ［隠す］ and no word that anything is hidden, and a member the
// server answers nothing (not one of the meeting's people, an admin included; an older server) is shown nothing at all —
// decided by the answer alone;
// what someone hid, or the member may no longer see, does not stay on an open card; a press goes at the list it was made on;
// a failed read leaves the summary usable.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const TITLE = '会議で分かったこと'
async function openRead(page: Page, findings: string) {
  const state = await openPreview(page, 'meetings', { findings })
  await page.evaluate(() => (window as unknown as { __acbMeetings: { finish(id: string): void } }).__acbMeetings.finish('meeting-teirei01'))
  await page.getByRole('button', { name: '定例ミーティングを開く' }).click()
  const card = page.getByTestId('record-card')
  await expect(card.getByRole('region', { name: '要約' })).toContainText('日報の書き方を見直し')
  await expect(page.locator('#log')).toContainText('findings')
  return { state, card, fold: card.getByRole('region', { name: TITLE }), toggle: card.getByRole('button', { name: new RegExp(`^${TITLE}`) }) }
}

test('folded with its count; a row opens the minutes\' words and who said them', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await expect(toggle).toHaveText(/（3）/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(fold.locator('[data-finding]')).toHaveCount(0)
  await toggle.click()
  await expect(fold.locator('[data-finding]')).toHaveCount(3)
  await expect(fold).not.toContainText('部署ごとに書き方が違うので')
  await fold.getByRole('button', { name: /^日報の書き方は/ }).click()
  await expect(fold).toContainText('「部署ごとに書き方が違うので」')
  await expect(fold).toContainText('言った人：田村（AI の読み取り）')
  await fold.getByRole('button', { name: /^締め日を/ }).click()
  await expect(fold).toContainText('根拠の言葉は、もう残っていません')
  expectNoPageErrors(state)
})

test('one is hidden at once and said to be hidden from everyone; ［元に戻す］ puts it back', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await fold.getByRole('button', { name: '「勉強会の会場はまだ決まっていない。」を隠す' }).click()
  const said = fold.getByRole('status')
  await expect(said).toContainText('この会議の人みんなから隠しました')
  await expect(fold.locator('[data-finding]')).toHaveCount(2)
  await expect(page.locator('#log')).toContainText('findings hide fnd-2@v1')
  await said.getByRole('button', { name: '元に戻す' }).click()
  await expect(fold.locator('[data-finding]')).toHaveCount(3)
  await expect(fold).not.toContainText('隠したもの')
  expectNoPageErrors(state)
})

test('all are hidden after a confirm, and put back in one press', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await fold.getByRole('button', { name: '全部隠す' }).click()
  const dialog = page.getByRole('dialog', { name: '全部隠しますか？' })
  await expect(dialog).toContainText('この会議の人みんなに見えなくなります。元に戻せるのは、隠した人（あなた）だけです。')
  await dialog.getByRole('button', { name: 'やめる' }).click()
  await expect(page.locator('#log')).not.toContainText('findings hide')
  await fold.getByRole('button', { name: '全部隠す' }).click()
  await dialog.getByRole('button', { name: '全部隠す' }).click()
  await expect(fold.locator('[data-finding]')).toHaveCount(0)
  await expect(fold.getByRole('region', { name: '隠したもの' })).toContainText('隠したもの 3件')
  await fold.getByRole('button', { name: '自分が隠したものを全部元に戻す' }).click()
  await expect(page.locator('#log')).toContainText('findings put-back all@v2')
  await expect(fold.locator('[data-finding]')).toHaveCount(3)
  expectNoPageErrors(state)
})

test('what someone else hid: how many and by whom, neither its words nor ［元に戻す］', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'hidden')
  await expect(toggle).toHaveText(/（1）/)
  await toggle.click()
  const hidden = fold.getByRole('region', { name: '隠したもの' })
  await expect(hidden).toContainText('鈴木さんが 2件 隠しました')
  await expect(fold).not.toContainText('勉強会の会場')
  await expect(hidden.getByRole('button')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('someone added later: the statements and the words, no speaker, nothing to press, nothing said of what is hidden', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'later')
  await toggle.click()
  await fold.getByRole('button', { name: /^日報の書き方は/ }).click()
  await expect(fold).toContainText('「部署ごとに書き方が違うので」')
  await expect(fold).not.toContainText('言った人')
  await expect(fold).not.toContainText('隠')
  await expect(fold.getByRole('button', { name: /隠す|元に戻す/ })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a member the server answers nothing (not one of the meeting\'s people, an admin included; an older server): nothing at all', async ({ page }) => {
  const { state, card } = await openRead(page, 'none')
  await expect(card.getByRole('region', { name: 'やることの案' })).toBeVisible()
  await expect(card).not.toContainText(TITLE)
  expectNoPageErrors(state)
})

const main = (page: Page, what: 'otherHides' | 'findingsGone') =>
  page.evaluate(w => (window as unknown as { __acbMeetings: Record<string, () => void> }).__acbMeetings[w](), what)

test('someone else hid one while the card is open: gone when the member comes back to the window', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await expect(fold).toContainText('読む側が困っている')
  await main(page, 'otherHides')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(fold.locator('[data-finding]')).toHaveCount(2)
  await expect(fold).not.toContainText('読む側が困っている')
  expectNoPageErrors(state)
})

test('the list changed meanwhile: a press hides nothing, the list is read again and said so', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await expect(page.locator('#log')).toHaveText(/findings\nfindings$/)
  await main(page, 'otherHides')
  await fold.getByRole('button', { name: /会場はまだ.*を隠す/ }).click()
  await expect(fold.getByRole('status')).toHaveText('内容が変わったので、新しくしました。')
  await expect(fold.locator('[data-finding]')).toHaveCount(2)
  await expect(fold).toContainText('勉強会の会場はまだ決まっていない')
  await fold.getByRole('button', { name: /会場はまだ.*を隠す/ }).click()
  await expect(fold.locator('[data-finding]')).toHaveCount(1)
  expectNoPageErrors(state)
})

test('［全部隠す］ hides the list it was asked on, never one that changed behind the question', async ({ page }) => {
  const { state, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await expect(page.locator('#log')).toHaveText(/findings\nfindings$/)
  await fold.getByRole('button', { name: '全部隠す' }).click()
  await main(page, 'otherHides')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('[data-finding]')).toHaveCount(2)
  await page.getByRole('dialog', { name: '全部隠しますか？' }).getByRole('button', { name: '全部隠す' }).click()
  await expect(page.locator('#log')).toContainText('findings hide all@v1')
  await expect(fold.getByRole('status')).toHaveText('内容が変わったので、新しくしました。')
  await expect(fold.locator('[data-finding]')).toHaveCount(2)
  expectNoPageErrors(state)
})

test('no longer one of the meeting\'s people: a refused press takes the list off the screen', async ({ page }) => {
  const { state, card, fold, toggle } = await openRead(page, 'attended')
  await toggle.click()
  await expect(fold.locator('[data-finding]')).toHaveCount(3)
  await main(page, 'findingsGone')
  await fold.getByRole('button', { name: /会場はまだ.*を隠す/ }).click()
  await expect(card).not.toContainText(TITLE)
  expectNoPageErrors(state)
})

test('a failed read is said with ［もう一度］, the summary still there', async ({ page }) => {
  const { state, card, toggle } = await openRead(page, 'fail')
  await expect(card.getByRole('alert')).toContainText('会議で分かったことを読み込めませんでした')
  await card.getByRole('button', { name: 'もう一度', exact: true }).click()
  await expect(toggle).toHaveText(/（3）/)
  expectNoPageErrors(state)
})
