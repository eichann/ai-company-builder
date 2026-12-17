// DEMO ONLY. Walks the 「ACB開発の地図」 demo and saves its screenshots (the demo server must be running,
// see vite.config.ts here):   cd client && node tests/demo/devmap/shoot.mjs <folder> [suffix]
// Files: <folder>/ACB_開発の地図_デモ_<n>_<name><suffix>.png
import { chromium } from '@playwright/test'
import path from 'node:path'

const [dir, suffix = ''] = process.argv.slice(2)
if (!dir) throw new Error('usage: shoot.mjs <folder> [suffix]')
const URL = process.env.DEMO_URL ?? 'http://127.0.0.1:4194/tests/dev-map-demo.html'
const IDEA = '日程を入れた予定に、もとの連絡へのリンクを付ける（予定から返事のやりとりに戻れるように）'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 2 })
page.setDefaultTimeout(20000)
const frame = page.frameLocator('iframe[title="ACB開発の地図"]')
const shot = async name => { await page.waitForTimeout(700); await page.screenshot({ path: path.join(dir, `ACB_開発の地図_デモ_${name}${suffix}.png`) }) }
const next = async () => { await page.getByRole('group', { name: '見本の進め方' }).getByRole('button').click(); await page.waitForTimeout(800) }

await page.goto(URL)
await frame.getByText('配っているアプリ').waitFor()
await shot('1_作業台')

await next()
await frame.getByRole('radio', { name: '変える' }).click()
await frame.getByRole('button', { name: 'これで決める' }).waitFor()
await shot('2_決めること')

await frame.getByRole('button', { name: 'これで決める' }).click()
await frame.getByText('決めた：変える').waitFor()
await shot('3_答えた')

await next()
await frame.getByRole('region', { name: 'メールと連絡' }).waitFor()
await shot('4_機能の地図')

await next()
await frame.getByText('新しく決めた').waitFor()
await shot('5_決めたことに入った')

await next()
await frame.getByRole('list').filter({ hasText: '点検：カード' }).first().waitFor()
await shot('6_経緯')

await frame.getByRole('button', { name: /inbox.md/ }).click()
await page.getByRole('complementary', { name: 'コードの正本（読むだけ）' }).waitFor()
await frame.locator('#sec-now').evaluate(e => e.scrollIntoView({ block: 'start' }))
await shot('7_今どう動くか・正本を開く')
await page.getByRole('button', { name: '閉じる' }).click()

await frame.getByRole('textbox', { name: 'アイデア' }).fill(IDEA)
await frame.getByRole('textbox', { name: 'アイデア' }).evaluate(e => e.scrollIntoView({ block: 'center' }))
await frame.getByRole('button', { name: '足す' }).click()
await frame.getByText('アイデアを足しました').waitFor()
await frame.locator('#sec-ideas').evaluate(e => e.scrollIntoView({ block: 'start' }))
await next()
await shot('8_アイデアを足した')

await next()
await frame.getByText('同じ言葉として探しています', { exact: false }).waitFor()
await shot('9_探す')

await next()
await frame.getByText('AI の下書き（確かめてください）').waitFor()
await shot('10_最近変わったこと')

await browser.close()
