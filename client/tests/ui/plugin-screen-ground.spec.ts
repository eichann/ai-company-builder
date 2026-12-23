// The ground a business plugin's screen is drawn on (plugin-frame.md "The four slots"): light in both of the app's modes.
// A screen does not know the app's mode, so it is written for a light page (its own text dark, its body often without a
// background of its own). On a dark ground its words would be dark on dark; on the light one they read in both modes.
// Screenshots: PLUGIN_SLOTS_SHOTS=<dir>.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect, type Page } from '@playwright/test'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { expectNoPageErrors, openPreview } from './helpers'

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'plugins', 'slots-sample')
const BASE = '/__plugin/slots-sample/0.1.0/ui/'
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css' }
const SHOTS = process.env.PLUGIN_SLOTS_SHOTS

async function servePackage(page: Page) {
  await page.route('**/__fixture/slots-sample/plugin.yaml', route => route.fulfill({ status: 200, contentType: 'text/plain', body: fs.readFileSync(path.join(FIXTURE, 'plugin.yaml'), 'utf8') }))
  await page.route('**/__plugin/**', async route => {
    const url = new URL(route.request().url())
    const name = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : ''
    const file = name && /^[a-z]+\.(html|js|css)$/.test(name) ? path.join(FIXTURE, 'ui', name) : ''
    if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ status: 200, contentType: TYPES[name.split('.').pop()!], body: fs.readFileSync(file), headers: { 'Content-Security-Policy': pluginFrameCsp(`${url.origin}${BASE}`) } })
  })
}

const WHITE = 'rgb(255, 255, 255)'
/** What shows through a screen that draws no background: the nearest ground behind its frame. */
const groundOf = (page: Page, title: string) => page.locator(`iframe[title="${title}"]`).evaluate(el => {
  for (let at: Element | null = el; at; at = at.parentElement) {
    const bg = getComputedStyle(at).backgroundColor
    if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg
  }
  return 'none'
})

for (const mode of ['light', 'dark'] as const) {
  test(`a plugin's screen is drawn on a light ground in the app's ${mode} mode: the record card's section and the tab`, async ({ page }) => {
    await servePackage(page)
    const state = await openPreview(page, 'plugin-slots')
    await page.evaluate(dark => { document.documentElement.classList.toggle('dark', dark) }, mode === 'dark')
    // The fixture's screen sets dark text and no background of its own, as most screens do.
    await expect(page.frameLocator('iframe[title="構成"]').locator('#answer')).toHaveText('記録：春の特番')
    expect(await groundOf(page, '構成')).toBe(WHITE)
    await page.getByRole('button', { name: /番組/ }).click()
    await expect(page.frameLocator('iframe[title="番組"]').locator('body')).not.toBeEmpty()
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `plugin-screen-ground-${mode}.png`) })
    expect(await groundOf(page, '番組')).toBe(WHITE)
    expectNoPageErrors(state)
  })
}
