// A mail card whose PDF was made from a document (tests/mail-made-pdf-ui.tsx). Protects: opening the card reads the draft
// as it is now, saying so, and nothing can be pressed on what may be replaced; a document changed before the press sends
// nothing — the new PDF, with its time, is shown and one more press sends exactly that version; one that could not be made
// again says from when the PDF is.
import { test, expect, type Locator } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

/** Press the send (whatever steps the card has before it). */
async function send(card: Locator) {
  const first = card.getByRole('button', { name: '確かめて送る' })
  if (await first.count()) await first.click()
  const press = card.getByRole('button', { name: 'この内容で送る' })
  await expect(press).not.toHaveAttribute('aria-disabled', 'true')
  await press.click()
}

test('the PDF is made again as the card opens, and once more when the document changed before the press', async ({ page }) => {
  const state = await openPreview(page, 'mail-made-pdf')
  const card = page.getByRole('group', { name: 'メール：提案書のご送付' })
  await expect(card).toContainText('もとの資料が変わっていれば、PDF を作り直します')
  await expect(card.getByRole('button', { name: /送る$/ })).toBeDisabled()
  await expect(card.getByRole('button', { name: '提案書.pdfを外す' })).toBeDisabled()
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await expect(card).toContainText('資料から作った PDF（12月24日 14:05）')
  await expect(card).not.toContainText('PDF を作り直します')

  await send(card)
  await expect(card).toContainText('まだ送っていません')
  await expect(card).toContainText('資料が変わったので PDF を作り直しました（12月24日 15:30）')
  await expect(page.getByLabel('送った版')).toHaveCount(0)

  await send(card)
  await expect(page.getByLabel('送った版')).toHaveText(`sha256:${'3'.repeat(64)}`)
  expectNoPageErrors(state)
})

test('a document that cannot be made again: the card says from when its PDF is, and that one can be sent', async ({ page }) => {
  const state = await openPreview(page, 'mail-made-pdf', { gone: '1' })
  const card = page.getByRole('group', { name: 'メール：提案書のご送付' })
  await expect(card).toContainText('付いているファイルを確かめています')
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await send(card)
  await expect(card).toContainText('12月24日 14:05 に作った PDF です。もとの資料から作り直せなかったため、このときのままです。')
  await send(card)
  await expect(page.getByLabel('送った版')).toHaveText(`sha256:${'2'.repeat(64)}`)
  expectNoPageErrors(state)
})

test('a PDF of a record that changed after the mail was written: the card says so, and sending takes no press more', async ({ page }) => {
  const state = await openPreview(page, 'mail-made-pdf', { record: '1' })
  const card = page.getByRole('group', { name: 'メール：提案書のご送付' })
  await expect(card).toContainText('記録から作った PDF です')
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await expect(card).toContainText('この下書きを書いたあとに記録が変わり、PDF を作り直しました。本文は前に書いたままです。')
  // What the AI could not confirm stands on the card with it.
  await expect(card.getByRole('list', { name: '確かめられなかったこと' })).toContainText('お支払いの時期')
  await send(card)
  await expect(page.getByLabel('送った版')).toHaveText(`sha256:${'2'.repeat(64)}`)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(card).not.toContainText('記録が変わり')
  expectNoPageErrors(state)
})

test('a document still showing 「要確認」: said on its line, the press asks first, and only the second yes sends', async ({ page }) => {
  const state = await openPreview(page, 'mail-made-pdf', { unfilled: '1' })
  const card = page.getByRole('group', { name: 'メール：提案書のご送付' })
  await expect(card).toContainText('付いているファイルを確かめています')
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await expect(card).toContainText('この資料に「要確認」の印が 2 つ残っています')
  await send(card)
  await expect(card.getByRole('alert')).toContainText('「要確認」の印も相手に届きます')
  await card.getByRole('button', { name: '送らない' }).click()
  await expect(card.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('送った版')).toHaveCount(0)
  await send(card)
  const anyway = card.getByRole('button', { name: '印を残したまま送る' })
  await expect(anyway).not.toHaveAttribute('aria-disabled', 'true')
  await anyway.click()
  await expect(page.getByLabel('送った版')).toHaveText(`印つき sha256:${'2'.repeat(64)}`)
  await expect(card).not.toContainText('残っています')
  expectNoPageErrors(state)
})
