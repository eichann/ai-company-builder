// The new 受け箱 on the real main screen (skill-layout-ui.html, frame=destinations, inbox=1, `decide`; notifications.md
// "The new 受け箱"). Guards: with the switch on, 受け箱 is 決めること (one line a row, opening the card today's screens open)
// and お知らせ (today's 受け箱 as it is: nothing of it lost); ⑦'s mark reaches the やること row by record id; an older server
// and the switch turned off give today's screens; off line keeps what was shown with its time; nothing left = 決めることは
// ありません.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const strip = (page: Page) => page.locator('[data-destination-strip]')
const inboxPlace = (page: Page) => strip(page).locator('[data-destination="inbox"]')
const decideList = (page: Page) => page.locator('[data-inbox-place="decide"]')

test('switch on: 決めること one line a row, an approval opens its card, お知らせ is today\'s 受け箱, ⑦\'s mark on the やること row', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', tasks: '1', decide: '1' })
  await expect(inboxPlace(page).locator('[data-decide-count]')).toHaveText('3')
  await inboxPlace(page).click()
  const list = decideList(page)
  await expect(list.getByRole('tab', { name: /決めること/ })).toHaveAttribute('aria-selected', 'true')
  await expect(list.locator('[data-decide-row]')).toHaveCount(3)
  await expect(list.locator('[data-decide-row="record:approval-0000aa"]')).toContainText('承認のお願いです')
  await expect(list.locator('[data-decide-row="record:task-aaaaaa1"]')).toContainText('案ができました')
  await expect(list.locator('[data-decide-row="record:task-accept01"]')).toContainText('引き受けるか決めてください')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-list.png` })

  // An approval opens today's approval card (the inbox's card tab); deciding happens only on the card.
  await list.locator('[data-decide-row="record:approval-0000aa"] button').click()
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeVisible()

  // お知らせ: today's 受け箱 without what 決めること shows — the approval is only in 決めること; the notice stays here.
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await expect(list.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await expect(list.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0)
  await expect(list.getByRole('tab', { name: /お知らせ/ }).locator('[data-inbox-waiting]')).toHaveCount(0)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-notices.png` })

  // やること: committed work in one line a row; the come-back is marked from 決めること by its record id.
  await strip(page).locator('[data-destination="tasks"]').click()
  const row = page.locator('[data-row-line="back"]')
  await expect(row).toContainText('A社 提案書を仕上げる')
  await expect(row.locator('[data-next-step]')).toHaveText('案ができました')
  await expect(page.locator('[data-list-group="mine"]')).toBeVisible()
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-tasks.png` })
  expectNoPageErrors(state)
})

test('the switch turned off in the member\'s menu gives today\'s screens back at once', async ({ page }) => {
  await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', tasks: '1', decide: '1' })
  await inboxPlace(page).click()
  await expect(decideList(page)).toBeVisible()
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  const item = page.getByRole('menuitemcheckbox', { name: /新しい受け箱/ })
  await expect(item).toHaveAttribute('aria-checked', 'true')
  await item.click()
  await expect(decideList(page)).toHaveCount(0)
  await expect(page.locator('[data-inbox-place="inbox"]')).toBeVisible()
  await expect(inboxPlace(page).locator('[data-inbox-waiting]')).toHaveText('1')
  expect(await page.evaluate(() => localStorage.getItem('newInbox:demo'))).toBeNull()
  await strip(page).locator('[data-destination="tasks"]').click()
  await expect(page.locator('[data-list-group]')).toHaveCount(0)

  // On again: it starts from nothing — the rows read before the switch went off never come back as if fresh.
  await page.evaluate(() => (window as unknown as { __acbLayout: { holdDecideReads: (on: boolean) => void } }).__acbLayout.holdDecideReads(true))
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  await page.getByRole('menuitemcheckbox', { name: /新しい受け箱/ }).click()
  await page.keyboard.press('Escape')
  await inboxPlace(page).click()
  await expect(decideList(page)).toContainText('読み込んでいます')
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __acbLayout: { holdDecideReads: (on: boolean) => void } }).__acbLayout.holdDecideReads(false))
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
})

test('an older server without 決めること: today\'s 受け箱 and やること, without a word', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', tasks: '1', decide: 'old' })
  await inboxPlace(page).click()
  await expect(page.locator('[data-inbox-place="inbox"]')).toBeVisible()
  await expect(decideList(page)).toHaveCount(0)
  await expect(inboxPlace(page).locator('[data-inbox-news]')).toHaveText('1')
  // Nothing of today's 受け箱 is left out without 決めること: the approval is its row again.
  await expect(page.locator('[data-inbox-row="record:approval-0000aa"]')).toBeVisible()
  await strip(page).locator('[data-destination="tasks"]').click()
  await expect(page.locator('[data-list-group]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('nothing to decide says so; off line keeps the rows with the time they were read', async ({ page }) => {
  await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', decide: 'empty' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-decide-empty]')).toContainText('決めることはありません')

  await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', decide: '1' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
  await page.evaluate(() => (window as unknown as { __acbLayout: { goOffline: () => void } }).__acbLayout.goOffline())
  await expect(decideList(page).locator('[data-decide-stale]')).toContainText('確かめたときのもの')
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
})

test('a record 決めること shows is left out of お知らせ, and opening it from 決めること reads its notices there too', async ({ page }) => {
  await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', decide: 'notice' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await expect(list.locator('[data-inbox-row="record:task-done0001"]')).toHaveCount(0)
  await list.getByRole('tab', { name: /決めること/ }).click()
  await list.locator('[data-decide-row="record:task-done0001"] button').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string }> } }).__acbLayout.calls
    .filter(c => c.name === 'markNotificationsRead').length)).toBe(1)
})

test('とまり (気づき, the box, 頼んだこと) is drawn once above the tabs, the same under 決めること and お知らせ', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', decide: '1', insights: '1', tomari: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  const once = async () => {
    await expect(page.locator('[data-tomari-talk]')).toHaveCount(1)
    await expect(page.getByRole('region', { name: '気づき' })).toHaveCount(1)
    // Outside the tab's panel: switching tabs neither draws it again nor takes it away.
    await expect(list.locator('[data-decide-top] [data-tomari-talk]')).toBeVisible()
    await expect(list.getByRole('tabpanel').locator('[data-tomari-talk]')).toHaveCount(0)
  }
  await once()
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await once()
  await page.locator('[data-tomari-talk] textarea').fill('あとで聞きたいこと')
  await list.getByRole('tab', { name: /決めること/ }).click()
  // One part, kept mounted: what was typed stays when the tab changes.
  await expect(page.locator('[data-tomari-talk] textarea')).toHaveValue('あとで聞きたいこと')
  expectNoPageErrors(state)
})

test('お知らせ is one plain list: no second heading, no あなた待ち, no kinds — and a stop 決めること does not show stays reachable there', async ({ page }) => {
  await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', decide: '1', stop: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  const panel = list.getByRole('tabpanel', { name: 'お知らせ' })
  await expect(panel.getByRole('heading')).toHaveCount(0)
  await expect(panel.getByText(/あなた待ち/)).toHaveCount(0)
  await expect(panel.locator('[data-inbox-elsewhere]')).toHaveCount(0)
  await expect(panel.locator('[data-inbox-kinds]')).toHaveCount(0)
  const chips = panel.getByRole('group', { name: '受け箱の絞り込み' })
  await expect(chips.getByRole('button')).toHaveText(['新着', /^確認したもの/])
  await expect(panel.getByRole('button', { name: '知らせの設定' })).toBeVisible()

  // The stopped job (あなた待ち today; not a decision of 決めること) is the first row, with its ［済んだ］; the notice under it.
  await expect(panel.locator('[data-inbox-row]')).toHaveCount(2)
  await expect(panel.locator('[data-inbox-row]').first()).toHaveAttribute('data-inbox-row', 'notice:n-stop')
  await expect(panel.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await panel.locator('[data-inbox-row="notice:n-stop"]').getByRole('button', { name: '済んだ' }).click()
  await expect(panel.locator('[data-inbox-row="notice:n-stop"]')).toHaveCount(0)

  // 確認したもの: what was looked at, as today.
  await chips.getByRole('button', { name: /^確認したもの/ }).click()
  await expect(panel.locator('[data-inbox-row="notice:n-stop"]')).toBeVisible()
  await chips.getByRole('button', { name: '新着' }).click()
  await panel.getByRole('button', { name: 'すべて確認した' }).click()
  await expect(panel.getByText('新着はありません。全部確認しました。')).toBeVisible()
})

test('without 決めること (an older server) or with the switch off, 受け箱 keeps today\'s heading, あなた待ち, kinds and とまり inside', async ({ page }) => {
  for (const decide of ['old', undefined]) {
    await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1', insights: '1', tomari: '1', stop: '1', ...(decide ? { decide } : {}) })
    await inboxPlace(page).click()
    const today = page.locator('[data-inbox-place="inbox"]')
    await expect(today.getByRole('heading', { name: '受け箱' })).toBeVisible()
    await expect(today.getByRole('group', { name: '受け箱の絞り込み' }).getByRole('button', { name: 'あなた待ち' })).toBeVisible()
    await expect(today.getByRole('region', { name: 'あなた待ち' })).toBeVisible()
    await expect(today.locator('[data-inbox-kinds]')).toBeVisible()
    await expect(today.locator('[data-inbox-row="record:approval-0000aa"]')).toBeVisible()
    await expect(today.locator('[data-tomari-talk]')).toHaveCount(1)
    await expect(decideList(page)).toHaveCount(0)
  }
})
