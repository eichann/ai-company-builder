/** The page where the FDE presses ［次からも守る］ or ［今回だけ］, in a real browser from the command to the file. Run by the kit's `test:ui`; `ACB_KIT_PAGE_PICTURES=<folder>` leaves its pictures. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { decidedCommand } from '../../src/lessons/command'
import { idOf, inUse, readRules, rulesFile } from '../../src/lessons/rules'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
let root = ''
test.beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'acb-kit-lessons-page-')); cpSync(join(KIT, 'sample-acb-only'), root, { recursive: true }) })
test.afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const ONE = { text: '金額は右の端をそろえ、一番大事な1つだけを大きくする', kind: 'large' }
const TWO = { text: '一覧の行には、次にすることを先に書く', kind: 'list' }
async function asked(page: Page, proposals: object[], press: () => Promise<void>, name: string) {
  const dir = join(root, 'sample-time-sheet@0.1.0')
  const ci = process.env.CI
  delete process.env.CI
  try {
    expect(await decidedCommand(dir, join(root, 'sample-time-sheet.sample.json'), { propose: JSON.stringify(proposals) }, async url => {
      await page.setViewportSize({ width: 900, height: 520 })
      await page.goto(url)
      const out = process.env.ACB_KIT_PAGE_PICTURES
      if (out) { mkdirSync(out, { recursive: true }); await page.screenshot({ path: join(out, `${name}.png`) }) }
      await press()
      await expect(page.getByRole('status')).toContainText('もらいました')
      return true
    }, 1)).toBe(0)
  } finally { if (ci !== undefined) process.env.CI = ci }
  return inUse(readRules(rulesFile(dir))).map(r => r.text)
}
const press = (page: Page, name: string) => () => page.getByRole('button', { name, exact: true }).click()

test('案が1つなら、［次からも守る］を1回押すだけで決まりになる', async ({ page }) => {
  expect(await asked(page, [ONE], press(page, '次からも守る'), 'one')).toEqual([ONE.text])
  // The next screen: said again, so its words are put right.
  writeFileSync(join(root, 'sample-time-sheet@0.1.0', 'ui', 'note.css'), '/* next */')
  const better = { text: '金額は右の端をそろえ、単位の「円」まで付ける', kind: 'lines', replaces: idOf(ONE.text) }
  expect(await asked(page, [better], press(page, '次からも守る'), 'instead')).toEqual([better.text])
})

test('案が2つでも押すのは1回。印を外した物は今回だけになる', async ({ page }) => {
  expect(await asked(page, [ONE, TWO], async () => { await page.getByRole('checkbox').first().uncheck(); await press(page, '次からも守る')() }, 'two')).toEqual([TWO.text])
})

test('［今回だけ］なら、何も足されない', async ({ page }) => {
  expect(await asked(page, [ONE], press(page, '今回だけ'), 'once')).toEqual([])
})
