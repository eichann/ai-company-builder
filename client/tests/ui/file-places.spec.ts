// ファイル's 「よく使う場所」 (design 「左レールと記録のオンオフ」 2026-12-11 §3-2; src/features/files/filePlaces.ts) on
// tests/skill-layout-ui.html: one line above the tree; the company's places are the member's departments; a folder's
// right-click adds a favourite; choosing one narrows the tree, ［すべて］ shows everything; only what was added or hidden
// is kept; a place not found says so and can be taken off; one the member no longer reads shows no name.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const KEY = 'filePlaces:u_me:demo'
const picker = (page: Page) => page.locator('[data-file-places]')
const openPicker = async (page: Page) => { await picker(page).getByRole('button', { name: /^よく使う場所/ }).click(); return page.getByRole('listbox', { name: 'よく使う場所' }) }
const kept = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), KEY)
const files = async (page: Page) => { await page.locator('[data-destination="files"]').click() }

test('nothing kept: ［すべて］ and the tree as before; the company\'s places are the member\'s departments, nothing is written', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', {})
  await files(page)
  await expect(picker(page).locator('[data-file-place-current]')).toHaveText('すべて')
  await expect(page.getByRole('button', { name: 'README.md' })).toBeVisible()
  const list = await openPicker(page)
  await expect(list.locator('[data-file-place]')).toHaveText(['すべて', '営業部', '開発部'])
  expect(await kept(page)).toBeNull()
  expectNoPageErrors(state)
})

test('choosing a place narrows the tree to it, ［すべて］ shows everything; the choice is kept', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', {})
  await files(page)
  await (await openPicker(page)).locator('[data-file-place="営業部"]').click()
  await expect(picker(page).locator('[data-file-place-current]')).toHaveText('営業部')
  await expect(page.getByRole('button', { name: '営業の進め方.md' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'README.md' })).toHaveCount(0)
  expect(await kept(page)).toEqual({ added: [], hidden: [], chosen: '営業部' })
  await (await openPicker(page)).locator('[data-file-place=""]').click()
  await expect(page.getByRole('button', { name: 'README.md' })).toBeVisible()
  expectNoPageErrors(state)
})

test('a folder\'s right-click adds it (★), and takes it off again; hiding a company place keeps only that', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', {})
  await files(page)
  await page.locator('[data-tree-path$="/総務"]').click({ button: 'right' })
  await page.getByRole('button', { name: 'よく使う場所に足す' }).click()
  const list = await openPicker(page)
  await expect(list.locator('[data-file-place="総務"]')).toBeVisible()
  await list.getByRole('button', { name: '営業部を隠す' }).click()
  await expect(list.locator('[data-file-place="営業部"]')).toHaveCount(0)
  expect(await kept(page)).toEqual({ added: [{ path: '総務' }], hidden: ['営業部'], chosen: null })
  await page.keyboard.press('Escape')
  await page.locator('[data-tree-path$="/総務"]').click({ button: 'right' })
  await page.getByRole('button', { name: 'よく使う場所から外す' }).click()
  expect((await kept(page)).added).toEqual([])
  expectNoPageErrors(state)
})

test('a place not found says so and is taken off (never another place); one no longer read shows no name', async ({ page }) => {
  const seed = { [KEY]: JSON.stringify({ added: [{ path: '総務/旧資料' }, { path: '役員会/議事録', private: true }], hidden: [], chosen: '役員会/議事録' }) }
  const state = await openPreview(page, 'skill-layout', { seed: JSON.stringify(seed) })
  await files(page)
  // The chosen place is not readable: the tree is never narrowed to it.
  await expect(picker(page).locator('[data-file-place-current]')).toHaveText('すべて')
  const list = await openPicker(page)
  await expect(list.locator('[data-file-place="総務/旧資料"] [data-file-place-missing]')).toHaveText('見つかりません')
  await expect(list.locator('[data-file-place-unreadable]')).toHaveText('見られなくなった場所')
  await expect(list).not.toContainText('役員会')
  await list.getByRole('button', { name: '旧資料を外す' }).click()
  await expect(list.locator('[data-file-place="総務/旧資料"]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a record\'s folder link outside the chosen place shows everything, so the folder is found', async ({ page }) => {
  const seed = { [KEY]: JSON.stringify({ added: [{ path: '総務' }], hidden: [], chosen: '総務' }) }
  const state = await openPreview(page, 'skill-layout', { seed: JSON.stringify(seed) })
  await files(page)
  await expect(picker(page).locator('[data-file-place-current]')).toHaveText('総務')
  await page.evaluate(() => (window as unknown as { __acbLayout: { revealFolder: (p: string) => Promise<void> } }).__acbLayout.revealFolder('/Users/demo/会社/営業部/提案書'))
  await expect(picker(page).locator('[data-file-place-current]')).toHaveText('すべて')
  await expect(page.locator('[data-tree-path$="/営業部/提案書"]')).toBeVisible()
  expectNoPageErrors(state)
})
