/** The exam's pictures: each screen drawn with the kit's parts in one headless browser, as wide as a look takes them. */
import { chromium } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stamped } from '../../parts'
import { KIT } from '../standard'
import type { Screen } from './screens'

const part = (file: string) => readFileSync(join(KIT, 'ui-parts', file), 'utf8')
const page = (draw: string) => `<!doctype html><html lang="ja"><meta charset="utf-8">
<style>${stamped('acb-tokens.css')}\n${part('acb-parts.css')}\n${part('acb/parts.css')}\n${part('acb-look.css')}</style><main class="acb-page"></main>
<script>${part('acb-bridge.js')}</script><script>${part('acb/base.js')}</script><script>${part('acb/card.js')}</script>
<script>{ const { el, card, rows, yen, day } = window.acbUi; document.querySelector('main').append(...[${draw}].flat(9)) }</script></html>`

export async function drawAll(screens: readonly Screen[]): Promise<Map<string, Buffer>> {
  const browser = await chromium.launch()
  try {
    const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const errors: string[] = []
    tab.on('pageerror', e => errors.push(e.message))
    const out = new Map<string, Buffer>()
    for (const s of screens) {
      await tab.setContent(page(s.draw))
      if (errors.length || (await tab.locator('main').innerText()).trim() === '') throw new Error(`見本の画面「${s.id}」が描けません: ${errors.join(' / ')}`)
      out.set(s.id, await tab.screenshot({ fullPage: true, animations: 'disabled' }))
    }
    return out
  } finally { await browser.close() }
}
