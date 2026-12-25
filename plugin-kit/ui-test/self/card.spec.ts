/**
 * The card part (ui-parts/acb/card.js) in Chromium: its order and strength hold whatever a screen gives it, a press is one
 * press, and what the screen test says of the look is read from the colours drawn. Run by the kit's `test:ui`.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { lookNotes, readScreen } from '../../src/screen-look'

const PARTS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui-parts')
const TOKENS = resolve(PARTS, '..', '..', 'shared', 'design-tokens')
const css = (...files: string[]) => files.map(f => `<style>${readFileSync(f, 'utf8')}</style>`).join('')
const js = (file: string) => `<script>${readFileSync(join(PARTS, file), 'utf8')}</script>`

/** The page's own script, as a screen would write it. */
async function screen(page: Page, script: string): Promise<void> {
  await page.goto('about:blank') // a second screen in one test: its scripts start afresh
  await page.setContent(`<!doctype html><html lang="ja"><head>${css(join(TOKENS, 'primitives.css'), join(TOKENS, 'theme.css'), join(PARTS, 'acb-parts.css'), join(PARTS, 'acb', 'parts.css'), join(PARTS, 'acb-look.css'))}</head><body><main id="app"></main>${js('acb/base.js')}${js('acb/card.js')}
    <script>const { el, draw, card, rows, yen } = window.acbUi; const app = document.getElementById('app'); window.pressed = 0\n${script}</script></body></html>`)
}
const pressed = (page: Page) => page.evaluate(() => (window as unknown as { pressed: number }).pressed)

test('大きい値は2つまで（3つ目は項目と値に並ぶ）、値の無い項目は出ず、いつもと違う事は値より上に出る', async ({ page }) => {
  await screen(page, `draw(app, card({ title: '申請する準備ができました', alerts: [null, '同じ件名の申請が、もうあるようです'],
    keyValues: [{ label: '金額', value: yen(23100) }, { label: '希望日', value: '1月22日' }, { label: '件名', value: '受付のいす' }], values: [{ label: '理由', value: null }] }))`)
  await expect(page.locator('.acb-ui-card-big > div')).toHaveCount(2)
  await expect(page.locator('.acb-ui-card-values > div')).toHaveText(['件名受付のいす'])
  const top = async (s: string) => (await page.locator(s).boundingBox())!.y
  expect(await top('.acb-ui-card-alert')).toBeLessThan(await top('.acb-ui-card-big'))
  const size = (s: string) => page.locator(s).first().evaluate(e => parseFloat(getComputedStyle(e).fontSize))
  expect(await size('.acb-ui-card-big dd')).toBeGreaterThan(await size('.acb-ui-card-values dd'))
})

test('主ボタンは、動いている間とダブルクリックの2回目では動かない。描き直しても［くわしく］は開いたまま', async ({ page }) => {
  await screen(page, `let done
    window.again = () => draw(app, card({ title: '申請', more: '中身', primary: { label: '申請する', onclick: () => { window.pressed++; window.again(); return new Promise(r => { window.finish = r }) } } }))
    window.again()`)
  await page.getByText('くわしく').click()
  await page.getByRole('button', { name: '申請する' }).dblclick()
  await page.getByRole('button', { name: '申請する' }).dispatchEvent('click')
  expect(await pressed(page)).toBe(1)
  await expect(page.locator('details')).toHaveAttribute('open', '')
  await page.evaluate(() => (window as unknown as { finish: () => void }).finish())
  await page.getByRole('button', { name: '申請する' }).click()
  expect(await pressed(page)).toBe(2)
})

test('見た目の注意は、部品でなく描かれた色で見つける。card と rows の画面には何も言わない', async ({ page }) => {
  const good = `draw(app, card({ title: '申請', keyValues: [{ label: '金額', value: yen(23100) }], primary: { label: '申請する', onclick() {} }, others: [{ label: '削除する', danger: true, onclick() {} }], more: el('button', { class: 'acb-button', 'data-primary': true }, 'コピーする') }), rows([{ key: 1, title: '名刺', value: yen(4200), action: { label: '進める', onclick() {} } }]))`
  await screen(page, good)
  expect(lookNotes(await page.locator('body').evaluate(readScreen))).toEqual([])
  await screen(page, `${good}\nfor (const [w, c] of [['保存する', 'primary'], ['送る', 'danger']]) { const b = document.createElement('button'); b.textContent = w; b.style.background = 'var(--color-' + c + ')'; app.append(b) }`)
  const notes = lookNotes(await page.locator('body').evaluate(readScreen))
  expect(notes.join('\n')).toMatch(/［申請する］［保存する］[\s\S]*赤です: ［送る］/)
  expect(notes).toHaveLength(2)
})
