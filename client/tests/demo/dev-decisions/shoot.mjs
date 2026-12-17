// DEMO ONLY. Walks the 「開発の決定」 demo and saves its screenshots (the demo server must be running, see
// vite.config.ts here):   cd client && node tests/demo/dev-decisions/shoot.mjs <folder> [suffix]
// Files: <folder>/ACB_開発の決定プラグイン_デモ_<n>_<name><suffix>.png
import { chromium } from '@playwright/test'
import path from 'node:path'

const [dir, suffix = ''] = process.argv.slice(2)
if (!dir) throw new Error('usage: shoot.mjs <folder> [suffix]')
const URL = process.env.DEMO_URL ?? 'http://127.0.0.1:4193/tests/dev-decisions-demo.html'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 2 })
const frame = page.frameLocator('iframe[title="開発の決定"]')
const shot = async name => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(dir, `ACB_開発の決定プラグイン_デモ_${name}${suffix}.png`) }) }
const next = async () => { await page.getByRole('group', { name: '見本の進め方' }).getByRole('button').click(); await page.waitForTimeout(500) }
const topic = async name => { await frame.getByRole('complementary', { name: '話題' }).getByRole('button', { name: new RegExp(name) }).click() }

await page.goto(URL)
await frame.getByRole('heading', { name: 'メールと連絡' }).waitFor()
await shot('1_話題と今の決まり')

await topic('開発の進め方')
await frame.getByRole('heading', { name: '置き換えの系譜' }).waitFor()
await shot('2_置き換えの系譜')

await next()
await frame.getByText('AI が書いています').first().waitFor()
await shot('3_変更届のボード')

await next()
await frame.getByRole('region', { name: '話題のファイルの差分' }).waitFor()
await shot('4_変更届の差分')

await frame.getByRole('button', { name: '承認のカードを開く' }).click()
await page.getByRole('group', { name: '承認のお願い' }).waitFor()
await shot('5_本体の承認カード')

await page.getByRole('group', { name: '承認のお願い' }).getByRole('button', { name: '承認する' }).click()
await frame.getByText('承認済み・まだファイルにはない').waitFor()
await page.getByRole('button', { name: '閉じる' }).click()
await shot('6_承認済み・未反映')

await frame.getByRole('button', { name: '反映する' }).click()
await frame.getByRole('heading', { name: 'プラグインとFDE' }).waitFor()
await shot('7_反映した話題')

await next()
await frame.getByRole('heading', { name: '週の点検' }).waitFor()
await shot('8_週の点検')

await frame.getByRole('button', { name: '直す相談をする' }).click()
await page.getByRole('complementary', { name: 'AIへの相談（新しく始める）' }).waitFor()
await shot('9_指摘から直す相談')
await page.getByRole('button', { name: '閉じる' }).click()

await next()
await frame.getByText('解消・問題なしにした指摘').waitFor()
await shot('10_指摘が直った')

await browser.close()
