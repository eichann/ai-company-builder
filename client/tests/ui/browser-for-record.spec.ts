// Site work for the record of a business step (`?for=1` of the two cards' previews): which record it is for is in sight on
// every form of the card, never behind ［くわしく］ — before the press, at an ask, while it runs with nothing to press
// (approved ahead) and after the end. A card of any other work has no such line.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const LINE = 'この作業は「架空商事の申し込み」のためです。'
const FORMS: Array<[string, string, Record<string, string>]> = [
  ['before the press', 'browser-inspection-card', { frame: '1' }],
  ['the person\'s own press', 'browser-inspection-card', { frame: '1', press: '1' }],
  ['an ask', 'browser-inspection-card', { frame: '1', ask: '1' }],
  ['running, nothing to press', 'browser-inspection-card', { frame: '1', result: 'running' }],
  ['after the end', 'browser-inspection-card', { frame: '1', result: 'receipt' }],
  ['after an end nobody knows', 'browser-inspection-card', { frame: '1', result: 'unknown' }],
  ['a list', 'browser-list-card', {}],
]
for (const [form, preview, query] of FORMS) {
  test(`${form}: whose record it is for is in sight, once`, async ({ page }) => {
    const state = await openPreview(page, preview, { ...query, for: '1' })
    await expect(page.locator('[data-for-record]')).toHaveCount(1)
    await expect(page.getByText(LINE)).toBeVisible()
    await openPreview(page, preview, query)
    await expect(page.locator('[data-for-record]')).toHaveCount(0)
    expectNoPageErrors(state)
  })
}
