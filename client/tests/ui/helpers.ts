import { type Locator, expect, type Page } from '@playwright/test'

/**
 * Opens a preview page (tests/<name>-ui.html) with the given query and fails
 * the test on any uncaught exception in the page — a component that throws
 * during render usually still shows *something*, so assertions alone can miss
 * it.
 */
export async function openPreview(page: Page, name: string, query: Record<string, string> = {}): Promise<{ errors: string[] }> {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const search = new URLSearchParams(query).toString()
  await page.goto(`/tests/${name}-ui.html${search ? `?${search}` : ''}`)
  await expect(page.locator('#root > *').first()).toBeAttached()
  return { errors }
}

/** No uncaught exception happened in the page so far. */
export function expectNoPageErrors(state: { errors: string[] }): void {
  expect(state.errors, 'uncaught exceptions in the page').toEqual([])
}

/** Press a mail card's send button as a person does: it counts a press only once it has been in view a moment (MailSendButton.tsx). */
export async function pressMailSend(button: Locator): Promise<void> {
  await button.scrollIntoViewIfNeeded()
  // Waited for before the click: a click that waits itself scrolls the button to the window's top and bottom edges in turn,
  // and presses there with whom it goes to off the screen. Two frames: what the scroll changed is drawn.
  await button.evaluate(() => new Promise(done => { requestAnimationFrame(() => requestAnimationFrame(done)) }))
  await expect(button).toBeEnabled()
  await button.click()
}
