// A business plugin's four slots in Chromium (plugin-frame.md "The four slots"), with the test
// package tests/fixtures/plugins/slots-sample: ① a left tab with the declared name whose content
// is the plugin's frame, ② the peek over it drawn by the core from the task list, ③ a section in
// the record card of the declared type whose frame gets only the record id and reads through the
// bridge, ④ a file menu item for the declared kinds that opens the frame with the company path.
// Turning the plugin off hides every slot. Screenshots: PLUGIN_SLOTS_SHOTS=<dir>.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect, type Page } from '@playwright/test'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { APP_UI_VERSION } from '../../shared/plugin-bridge-ops'
import { NOT_FOUND_ON_THIS_PC } from '../../shared/thing-words'
import { expectNoPageErrors, openPreview } from './helpers'

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'plugins', 'slots-sample')
const BASE = '/__plugin/slots-sample/0.1.0/ui/'
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css' }
const SHOTS = process.env.PLUGIN_SLOTS_SHOTS

async function servePackage(page: Page, manifest = (text: string) => text) {
  const network: string[] = []
  await page.route('**/__fixture/slots-sample/plugin.yaml', route => route.fulfill({ status: 200, contentType: 'text/plain', body: manifest(fs.readFileSync(path.join(FIXTURE, 'plugin.yaml'), 'utf8')) }))
  await page.route('**/__plugin/**', async route => {
    const url = new URL(route.request().url())
    const name = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : ''
    const file = name && /^[a-z]+\.(html|js|css)$/.test(name) ? path.join(FIXTURE, 'ui', name) : ''
    if (!file || !fs.existsSync(file)) { network.push(url.pathname); return route.fulfill({ status: 404, body: '' }) }
    return route.fulfill({
      status: 200, contentType: TYPES[name.split('.').pop()!], body: fs.readFileSync(file),
      headers: { 'Content-Security-Policy': pluginFrameCsp(`${url.origin}${BASE}`) },
    })
  })
  return network
}

const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `plugin-slots-${name}.png`) }) }

test('the four slots show the plugin\'s screens where it declared them, and none once it is turned off', async ({ page }) => {
  const network = await servePackage(page)
  const state = await openPreview(page, 'plugin-slots')
  const received = page.getByRole('list', { name: '本体が受け取ったもの' })

  // ③ The record card of type program_plan gets the 構成 section (not the task one); its frame
  // gets only the record id and reads the record through the bridge.
  const section = page.getByRole('region', { name: '構成' })
  await expect(section).toBeVisible()
  await expect(page.getByRole('region', { name: '番組のメモ' })).toHaveCount(0)
  const sectionFrame = page.frameLocator('iframe[title="構成"]')
  await expect(sectionFrame.locator('#context')).toHaveText('{"slot":"record_section","recordId":"program_plan-abc123"}')
  await expect(sectionFrame.locator('#answer')).toHaveText('記録：春の特番')
  await expect(received).toContainText('main co-preview slots-sample@0.1.0 records.get {"recordId":"program_plan-abc123"}')

  // Its button makes a document of the record: one press makes it in the member's 今日のフォルダ and opens it.
  await sectionFrame.getByRole('button', { name: '見積書を作る' }).click()
  await expect(sectionFrame.locator('#made')).toHaveText('作りました：見積書_春の特番.html')
  await expect(received).toContainText('make co-preview slots-sample@0.1.0 {"recordId":"program_plan-abc123","document":"quote"}')
  await expect(received).toContainText('open file /Users/me/会社/営業部/.personal/inbox/日付別/2026/20261224/ページ/見積書_春の特番.html')

  // ① The tab with the declared name, next to the core's; ② its peek on hover lists the member's
  // turn among items implementing `request` only, with the count on the tab.
  const tab = page.getByRole('button', { name: /番組/ })
  await expect(tab).toBeVisible()
  await expect(tab).toContainText('1')
  await tab.hover()
  const peek = page.getByRole('dialog', { name: '番組：あなたの番' })
  await expect(peek).toBeVisible()
  await expect(peek.getByRole('button')).toHaveText([/台本を確認する/])
  await shot(page, 'peek')
  await peek.getByRole('button', { name: /台本を確認する/ }).click()
  await expect(received).toContainText('open record task-aaa111')

  await tab.click()
  const tabFrame = page.frameLocator('iframe[title="番組"]')
  await expect(tabFrame.locator('#context')).toHaveText('{"slot":"tab"}')
  await expect(tabFrame.locator('#answer')).toHaveText('企画 3 件')
  await page.mouse.move(900, 700)
  await shot(page, 'tab')
  // Opened from an inbox row of the AI's changes: the tab's frame starts afresh, told the record (a later app's field).
  // One opened in another company (the member switched since) is never told to this company's frame.
  await page.getByRole('button', { name: 'ファイル' }).click()
  await page.getByRole('button', { name: '別の会社で記録つきで開いた' }).click()
  await expect(tabFrame.locator('#context')).toHaveText('{"slot":"tab"}')
  await page.getByRole('button', { name: 'ファイル' }).click()
  await page.getByRole('button', { name: '受け箱から記録つきで開く' }).click()
  await expect(tabFrame.locator('#context')).toHaveText('{"slot":"tab","recordId":"program_plan-abc123"}')
  // Handed once: the app letting go of the record (the member left the tab) neither restarts the frame nor tells it again.
  await tabFrame.locator('body').evaluate(b => b.setAttribute('data-kept', 'yes'))
  await page.getByRole('button', { name: '記録を手放す' }).click()
  await expect(tabFrame.locator('#context')).toHaveText('{"slot":"tab","recordId":"program_plan-abc123"}')
  await expect(tabFrame.locator('body')).toHaveAttribute('data-kept', 'yes')

  // ④ The file menu: the plugin's item on a PDF, not on a spreadsheet; it opens the frame with the company path.
  await page.getByRole('button', { name: 'ファイル' }).click()
  await page.getByRole('button', { name: '予算.xlsx' }).click({ button: 'right' })
  await expect(page.getByText('企画の資料にする')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '台本.pdf' }).click({ button: 'right' })
  await page.getByText('企画の資料にする').click()
  const dialog = page.getByRole('dialog', { name: '企画の資料にする' })
  await expect(dialog).toBeVisible()
  const actionFrame = page.frameLocator('iframe[title="企画の資料にする"]')
  // The dialog's Tab trap counts the frame: from 閉じる, Tab goes into the plugin, not back to 閉じる.
  await dialog.getByRole('button', { name: '閉じる' }).focus()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME')
  await expect(actionFrame.locator('#context')).toHaveText('{"slot":"file_action","path":"企画/台本.pdf","isFolder":false}')
  await shot(page, 'file-action')

  // The company turns it off: the tab, the section and the open dialog go.
  await page.evaluate(() => (window as unknown as { __acbPlugins: { turnOff(): void } }).__acbPlugins.turnOff())
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: /番組/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '構成' })).toHaveCount(0)
  await page.getByRole('button', { name: '台本.pdf' }).click({ button: 'right' })
  await expect(page.getByText('企画の資料にする')).toHaveCount(0)

  expect(network).toEqual([])
  expectNoPageErrors(state)
})

test('a plugin that needs a later app keeps its places, each saying that the app needs an update; no frame runs', async ({ page }) => {
  await servePackage(page, text => text.replace('bridge: 1', `bridge: 1\n  app: ${APP_UI_VERSION + 1}`).replace(/( +- \{ type: program_plan, label: )構成(.*)/, '$&\n$1見積$2'))
  const state = await openPreview(page, 'plugin-slots')
  const says = 'この画面を使うには、ACB アプリの更新が要ります。'
  await expect(page.getByRole('region', { name: '構成' })).toContainText(says)
  await expect(page.getByRole('region', { name: '見積' })).toContainText(says)
  await page.getByRole('button', { name: /番組/ }).click()
  await expect(page.getByText(says)).toHaveCount(3)
  await page.getByRole('button', { name: 'ファイル' }).click()
  await page.getByRole('button', { name: '台本.pdf' }).click({ button: 'right' })
  await page.getByText('企画の資料にする').click()
  await expect(page.getByRole('dialog', { name: '企画の資料にする' })).toContainText(says)
  await expect(page.locator('iframe')).toHaveCount(0)
  expectNoPageErrors(state)
})

// What a step made lies in the member's `.personal/`, which is never synced: the server calls every such file broken. The
// card asks the disk: there → a row that opens; gone → not found on this PC; nobody could look → nothing is claimed.
// 「つながりが切れています」 is for a shared file the server says is gone.
test('a file the AI made for the deal opens from its card; one looked for and gone is not on this PC, a shared one gone is broken', async ({ page }) => {
  const state = await openPreview(page, 'plugin-slots', { manual: '1', prepared: '1', made: '1' })
  const box = page.getByRole('region', { name: 'AI が用意したもの' })
  await expect(box.getByText(`ない.html${NOT_FOUND_ON_THIS_PC}`)).toBeVisible()
  await expect(box.getByText(NOT_FOUND_ON_THIS_PC)).toHaveCount(1)
  await expect(box.getByText('消した.mdつながりが切れています')).toBeVisible()
  await expect(box.getByText('つながりが切れています')).toHaveCount(1)
  await expect(box.getByRole('button', { name: /^見られない\.html/ })).toBeVisible()
  await box.getByRole('button', { name: /^ある\.html/ }).click()
  await expect(page.getByRole('list', { name: '本体が受け取ったもの' })).toContainText('/営業部/.personal/提案書/ある.html')
  await shot(page, 'made-files')
  expectNoPageErrors(state)
})
