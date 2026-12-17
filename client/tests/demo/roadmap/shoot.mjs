// DEMO ONLY. Walks the 「ACBでできること・これから」 demo and saves its screenshots (the demo server must be running,
// see vite.config.ts here):   cd client && node tests/demo/roadmap/shoot.mjs <folder> [suffix]
// Files: <folder>/ACB_できることとこれから_デモ_<n>_<name><suffix>.png
import { chromium } from '@playwright/test'
import path from 'node:path'

const [dir, suffix = ''] = process.argv.slice(2)
if (!dir) throw new Error('usage: shoot.mjs <folder> [suffix]')
const URL = process.env.DEMO_URL ?? 'http://127.0.0.1:4193/tests/roadmap-demo.html'
const WORDS = '商談の前に、前回の話を1枚にまとめてほしい。毎回、議事録と HubSpot を行ったり来たりしています。'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 2 })
page.setDefaultTimeout(20000)
const frame = page.frameLocator('iframe[title="できること・これから"]')
const shot = async name => { await page.waitForTimeout(600); await page.screenshot({ path: path.join(dir, `ACB_できることとこれから_デモ_${name}${suffix}.png`) }) }
const next = async () => { await page.getByRole('group', { name: '見本の進め方' }).getByRole('button').click(); await page.waitForTimeout(700) }
const tab = async name => { await frame.getByRole('navigation', { name: '見るもの' }).getByRole('button', { name: new RegExp(`^${name}`) }).click() }

await page.goto(URL)
await frame.getByRole('heading', { name: /法人営業/ }).first().waitFor()
await shot('1_できること')

await next()
await frame.getByRole('heading', { name: /今月/ }).waitFor()
await shot('2_これから')

await tab('リクエスト')
await frame.getByRole('textbox', { name: 'したいこと' }).fill(WORDS)
await shot('3_リクエストを書く')
await frame.getByRole('button', { name: '送る' }).click()
await frame.getByText('AI が整理しています').first().waitFor()
await next()

await next()
await frame.getByText('商談が週に5件ほど', { exact: false }).waitFor()
await shot('4_AIが整理した・私も')

await next()
await frame.getByRole('radio', { name: 'やる' }).click()
await frame.getByRole('region', { name: '決める' }).waitFor()
await frame.getByText('商談の前に、前回までの話を1枚にまとめる').first().evaluate(e => e.closest('li').scrollIntoView({ block: 'start' }))
await shot('5_決める人の番')

await frame.getByRole('button', { name: 'この答えで承認へ' }).click()
await page.getByRole('group', { name: '承認のお願い' }).waitFor()
await shot('6_本体の承認カード')

await page.getByRole('group', { name: '承認のお願い' }).getByRole('button', { name: '承認する' }).click()
await frame.getByText('リクエストから（3人）').waitFor()
await page.getByRole('button', { name: '閉じる' }).click()
await shot('7_これからに入った')

await next()
await frame.getByText('佐藤さん・中村さんが試している').waitFor()
await shot('8_試している')

await next()
await frame.getByText('あなたのリクエスト').first().waitFor()
await shot('9_最近入ったこと')

await tab('できること')
await frame.getByText('新しく入った').first().waitFor()
await shot('10_できることに増えた')

await browser.close()
