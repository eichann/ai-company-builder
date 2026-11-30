// 設定 → AI に任せること → とまり (piece T14) on tests/download-folders-ui.html: the part sits at the top of the section,
// a step is chosen with one press (radio semantics, saved at once), the key is changed in place by pressing it (a key
// the app uses is refused and nothing is saved), and the line beside the length follows what the agent answered.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const settings = (page: Page) => page.getByRole('dialog', { name: '設定' })
const part = (page: Page) => settings(page).locator('[data-tomari-settings]')
const saved = (page: Page) => page.evaluate(() => (window as unknown as { __tomariSaved?: unknown[] }).__tomariSaved ?? [])

test('とまり comes first in 「AI に任せること」, and one press on a step saves it', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  await expect(part(page)).toBeVisible()
  // Above the member's switches.
  const tomariTop = (await part(page).boundingBox())!.y
  const switchTop = (await settings(page).locator('[data-my-switch]').first().boundingBox())!.y
  expect(tomariTop).toBeLessThan(switchTop)

  const steps = part(page).getByRole('radiogroup', { name: 'とまりが覚え直すまでの長さ' })
  await expect(steps.getByRole('radio')).toHaveCount(4)
  await expect(steps.getByRole('radio', { name: /ふつう/ })).toHaveAttribute('aria-checked', 'true')
  await steps.getByRole('radio', { name: /長め/ }).first().click()
  await expect(steps.getByRole('radio', { name: /^長め/ })).toHaveAttribute('aria-checked', 'true')
  await expect(steps.getByRole('radio', { name: /ふつう/ })).toHaveAttribute('aria-checked', 'false')
  expect(await saved(page)).toEqual([{ compaction: 'long' }])
  // No tokens in the words a member reads.
  await expect(part(page)).not.toContainText('トークン')
  expectNoPageErrors(state)
})

test('the key is changed by pressing it in place; a key the app already uses is refused and not saved', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const key = part(page).locator('[data-tomari-call-key]')
  await expect(key).toContainText('Space')
  await key.click()
  await expect(key).toHaveText('キーを押してください（Esc でやめる）')
  await page.keyboard.press('ControlOrMeta+k')
  await expect(part(page).getByRole('alert')).toContainText('使っています')
  expect(await saved(page)).toEqual([])
  await page.keyboard.press('ControlOrMeta+Shift+KeyJ')
  await expect(key).toContainText('J')
  expect(await saved(page)).toHaveLength(1)
  await expect(part(page).getByRole('alert')).toHaveCount(0)
  // Esc stops catching without closing the settings.
  await key.click()
  await page.keyboard.press('Escape')
  await expect(settings(page)).toBeVisible()
  await expect(key).toContainText('J')
  await part(page).getByRole('button', { name: 'はじめのキーに戻す' }).click()
  await expect(key).toContainText('Space')
  expect((await saved(page)).at(-1)).toEqual({ callKey: null })
  expectNoPageErrors(state)
})

test('the line beside the length: 「効いていません」, 「確かめられません」, or not used, from the agent\'s own answer', async ({ page }) => {
  let state = await openPreview(page, 'download-folders', { tab: 'mine', tomari: 'off' })
  await expect(part(page).locator('[data-tomari-compaction-note="not-in-effect"]')).toContainText('この AI では、いまこの設定が効いていません')
  expectNoPageErrors(state)

  state = await openPreview(page, 'download-folders', { tab: 'mine', tomari: 'codex' })
  await expect(part(page).locator('[data-tomari-compaction-note="cannot-confirm"]')).toContainText('確かめられません')
  expectNoPageErrors(state)

  state = await openPreview(page, 'download-folders', { tab: 'mine', tomari: 'apikey' })
  await expect(part(page).locator('[data-tomari-compaction-note="not-used"]')).toBeVisible()
  expectNoPageErrors(state)

  state = await openPreview(page, 'download-folders', { tab: 'mine' })
  await expect(part(page).locator('[data-tomari-compaction-note="quiet"]')).toBeVisible()
  expectNoPageErrors(state)
})

test('where main\'s gate does not show とまり (role unknown), only 「とまりを使う」 is there, none of the rest', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', tomarishown: 'no' })
  await expect(part(page).getByRole('switch', { name: 'とまりを使う' })).toHaveAttribute('aria-checked', 'true')
  await expect(settings(page).getByText('とまりが覚え直すまでの長さ')).toHaveCount(0)
  await expect(part(page).locator('[data-tomari-call-key]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('「とまりを使う」 off hides the rest and is saved at once; on again brings it back', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const toggle = part(page).getByRole('switch', { name: 'とまりを使う' })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(await saved(page)).toEqual([{ enabled: false }])
  await expect(settings(page).getByText('とまりが覚え直すまでの長さ')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(settings(page).getByText('とまりが覚え直すまでの長さ')).toBeVisible()
  expectNoPageErrors(state)
})

test('on an agent とまり cannot run on (Codex), one line says so', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', tomari: 'codex' })
  await expect(part(page).locator('[data-tomari-agent-refusal]')).toHaveText('この AI では、とまりをまだ使えません。とまりは Claude Code で使えます。')
  expectNoPageErrors(state)
  const claude = await openPreview(page, 'download-folders', { tab: 'mine' })
  await expect(part(page).locator('[data-tomari-agent-refusal]')).toHaveCount(0)
  expectNoPageErrors(claude)
})
