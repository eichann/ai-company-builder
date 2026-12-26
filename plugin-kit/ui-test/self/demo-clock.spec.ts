/**
 * A demo step started by a time (`clock:` in the script): the exported demo, played in Chromium, shows the band on
 * that step only — an example of the timed step's run, never "it is now 08:00" — and hides it again on the next step.
 * Run by the kit's `test:ui` (with the other self specs).
 */
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../../src/create'
import { buildDemo, demoScriptFor } from '../../src/demo/export'
import { demoPieces } from '../../src/demo/pieces-built'
import { makeTempDir } from '../../../shared/testing/temp-dirs'

const roots: string[] = []
test.afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
// The real app's page is built once (then cached); a busy machine takes minutes for it, which is no test's own time.
test.beforeAll(() => { test.setTimeout(600_000); demoPieces() })

/** The sample plugin with a step started at 08:00, and its script's 「AI が案を出す」 played as that step's run. */
function timedSample(): { dir: string; script: string } {
  const root = makeTempDir('acb-kit-demo-clock-')
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const timed = '  morning_check:\n    label: 朝の確かめ\n    when: { every: day, at: "08:00" }\n    start: ai_turn\n    procedure: { default: steps/reflect-meeting.md, overridable: false }\n    tools: [records]\n    actions: [deal.finish_after_meeting]\n    creates: []\n'
  const manifest = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('steps:\n', `steps:\n${timed}`))
  cpSync(join(demoScriptFor(SAMPLE_DIR, existsSync)!, '..'), join(root, 'demo'), { recursive: true })
  const script = join(root, 'demo', 'script.yaml')
  const before = readFileSync(script, 'utf8')
  const after = before.replace('    ai: ai/reflect-meeting.json\n', '    ai: ai/reflect-meeting.json\n    clock: "08:00"\n')
  expect(after, '台本に「AI が案を出す」の記録がありません').not.toBe(before)
  writeFileSync(script, after)
  return { dir, script }
}

test('時刻で動く手順の場面だけ、その手順の実行の例だと帯で言い、次の場面では消える', async ({ page }) => {
  test.setTimeout(240_000)
  const { dir, script } = timedSample()
  const out = join(roots.at(-1)!, 'demo.html')
  writeFileSync(out, await buildDemo({ dir, data: SAMPLE_DATA, script }))
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.goto(pathToFileURL(out).href)
  const settle = async (title: string) => {
    await expect(page.locator('#step-title')).toHaveText(title, { timeout: 40_000 })
    await expect(page.locator('#check')).toHaveAttribute('data-state', 'ok', { timeout: 40_000 })
  }
  // An ordinary step: no band.
  await settle('会議が終わる')
  await expect(page.locator('#clock')).toHaveCount(0)
  await page.locator('#next').click()
  // The timed step: the band names the time and the step, as an example.
  await settle('AI が案を出す')
  await expect(page.locator('#clock')).toHaveText('08:00 に動く手順「朝の確かめ」の、AI の実行の例です')
  await expect(page.locator('#clock')).toHaveAttribute('role', 'status')
  await page.locator('#next').click()
  // The next step hides it again.
  await settle('営業が承認する')
  await expect(page.locator('#clock')).toHaveCount(0)
  expect(errors).toEqual([])
})
