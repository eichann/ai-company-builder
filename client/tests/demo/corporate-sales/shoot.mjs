// DEMO ONLY. Walks the corporate-sales demo and saves its screenshots (the demo server must be running, see
// vite.config.ts here):   cd client && node tests/demo/corporate-sales/shoot.mjs <folder> [suffix]
// Files: <folder>/ACB_法人営業の画面の見本_<n><name><suffix>.png
import { chromium } from '@playwright/test'
import path from 'node:path'

const [dir, suffix = ''] = process.argv.slice(2)
if (!dir) throw new Error('usage: shoot.mjs <folder> [suffix]')
const URL = process.env.DEMO_URL ?? 'http://127.0.0.1:4192/tests/corporate-sales-demo.html'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 2 })
const frame = page.frameLocator('iframe[title="案件"]')
const shot = async name => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(dir, `ACB_法人営業の画面の見本_${name}${suffix}.png`) }) }
const next = async () => { await page.getByRole('group', { name: '見本の進め方' }).getByRole('button').click(); await page.waitForTimeout(400) }
const scrollCard = async text => { await frame.getByText(text, { exact: true }).first().scrollIntoViewIfNeeded(); await frame.locator('.deal-card').evaluate((el, t) => { const h = [...el.querySelectorAll('h3')].find(x => x.textContent === t); if (h) el.scrollTop = h.offsetTop - 16 }, text) }

await page.goto(URL)
await frame.getByRole('heading', { name: 'みなと精機 生成AI研修の導入' }).waitFor()
await shot('1_朝の案件一覧')

await next()
await frame.getByText('AI が読んでいます').first().waitFor()
await shot('2_議事録が届く')

await next()
await frame.getByRole('heading', { name: 'AI がしたこと・人が決めたこと' }).waitFor()
await shot('3_AIが読んで書いた')

await scrollCard('議事録から書いたもの')
await shot('4_議事録から書いたもの')

await frame.getByRole('button', { name: /承認待ち（森さん）/ }).first().click()
await page.getByRole('group', { name: '承認のお願い' }).waitFor()
await shot('5_承認のカード')

await page.getByRole('group', { name: '承認のお願い' }).getByRole('button', { name: '承認する' }).click()
await frame.getByText('承認され、書きました').first().waitFor()
await page.waitForTimeout(600)
await scrollCard('議事録から書いたもの')
await shot('6_承認されたあと')

await page.getByRole('button', { name: '閉じる' }).click()
await scrollCard('次の商談の提案書（たたき台）')
await shot('7_提案書のたたき台')
await frame.getByRole('button', { name: 'スライドで見る' }).first().click()
await frame.getByRole('button', { name: '次へ →' }).click()
await shot('8_提案書をスライドで見る')
await frame.getByRole('button', { name: '閉じる' }).click()

await scrollCard('つながっているもの')
await frame.getByRole('button', { name: /12\/17 みなと精機 定例/ }).first().click()
await page.waitForTimeout(800)
await shot('9_つながった議事録を開く')

await frame.locator('.deal-card').evaluate(el => { el.scrollTop = 0 })
await frame.getByRole('button', { name: 'AI に相談する' }).click()
await page.waitForTimeout(400)
await shot('10_AIに相談する')

await browser.close()
