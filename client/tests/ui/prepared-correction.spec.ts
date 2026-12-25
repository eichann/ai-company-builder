// ［AI に直してもらう］ on 「確かめて送る」's own card (PreparedSetCard.tsx, tests/prepared-set-card-ui.tsx). Protects: while it waits, runs
// or was left halfway there is nothing to send; what is not corrected is in sight, never folded; the member's words are
// not lost; one blue button at a time.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const card = (page: Page) => page.getByRole('group', { name: 'AI が用意したものを、まとめて送ります' })
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true })
/** The card's one line under its title. */
const line = (page: Page) => card(page).getByRole('status').first()
type Server = { start: () => void; end: (left: string[]) => void; lack: () => void; elsewhere: () => void; unreached: () => void; break: () => void; givenBack: () => void; refuse: (said: string) => void; asked: () => unknown; stops: () => unknown }
const server = (page: Page, call: keyof Server, arg?: unknown) => page.evaluate(([c, a]) => ((window as unknown as { server: Record<string, (x: unknown) => unknown> }).server)[c as string](a), [call, arg] as const)
const shot = async (page: Page, name: string) => { if (process.env.CORRECTION_SCREENSHOTS) await card(page).screenshot({ path: `${process.env.CORRECTION_SCREENSHOTS}-${name}.png` }) }

const ask = async (page: Page, words: string) => {
  await button(page, 'AI に直してもらう').click()
  await card(page).getByLabel('どこを直しますか').fill(words)
  await button(page, '頼む').click()
}

test('asked, corrected and shown: before → after with whom and the amount first, what is left above them, then one press', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await shot(page, '1-before')
  await button(page, 'AI に直してもらう').click()
  await expect(button(page, '確かめて送る')).toHaveCount(0)
  await expect(button(page, '頼む')).toBeDisabled()
  await expect(card(page)).toContainText('直し始めると、いまの内容は送れなくなります')
  await card(page).getByLabel('どこを直しますか').fill('4名分の120万円に直して')
  await shot(page, '2-field')
  await button(page, '頼む').click()
  await expect(line(page)).toHaveText('ほかの作業が終わったら、AI が直し始めます')
  await expect(button(page, '確かめて送る')).toHaveCount(0)
  expect(await server(page, 'asked')).toEqual([{ of: 'run-preview01', correction: null, words: '4名分の120万円に直して', state: 'waiting' }])
  await server(page, 'start')
  await expect(line(page)).toHaveText('AI が直しています：メールの下書きを直しています')
  await expect(button(page, '確かめて送る')).toHaveCount(0)
  await shot(page, '3-working')
  await server(page, 'end', [])
  await expect(line(page)).toHaveText('直しました。変わった所を確かめてください')
  const rows = card(page).getByLabel('変わった所').locator('[data-fact]')
  await expect(rows.locator('dt')).toHaveText(['金額', '件名', '本文'])
  await expect(rows.nth(2)).toContainText('1,300,000 円')
  await expect(card(page)).toContainText('ほかに変えた記録：架空商事の議事録、（あなたには見えない記録）')
  await expect(card(page).getByRole('note').filter({ hasText: '直っていない所' })).toHaveCount(0)
  // Which thing each is of; the rows below say none of it twice, and open on a press.
  await expect(rows.nth(0)).toContainText('サンプルCRM')
  await expect(rows.nth(1)).toContainText('メール')
  const [amount, mail] = ['amount', 'thanks'].map(s => card(page).locator(`[data-slot="${s}"] details`).first())
  await expect(amount).not.toHaveAttribute('open')
  await expect(mail).not.toHaveAttribute('open')
  // Never folded: whom it goes to, and what could not be confirmed.
  await expect(card(page).locator('[data-mail-to]')).toBeVisible()
  await expect(card(page).getByText('次回の日程').filter({ visible: true })).toHaveCount(1)
  await expect(card(page).getByText('ほかに変えた記録')).toBeHidden()
  // The quote of before is not what the corrected amount rests on.
  await expect(card(page)).toContainText('根拠：あなたの直し')
  await expect(card(page).getByText('根拠：『')).toHaveCount(0)
  await expect(button(page, '確かめて送る')).toBeVisible()
  await shot(page, '4-corrected')
  await mail.locator('summary').first().click()
  await expect(mail.getByText('お見積りは 1,300,000 円で進めます。')).toBeVisible()
  await mail.locator('summary').first().click()
  expect(await server(page, 'asked')).toEqual([])
  // Corrected once more is offered, and the press says what changed was shown.
  await expect(button(page, 'AI に直してもらう')).toBeVisible()
  await pressMailSend(button(page, '確かめて送る'))
  await expect.poll(async () => JSON.parse((await page.locator('#pressed').textContent()) || 'null')).toMatchObject({ hash: `sha256:${'6'.repeat(64)}`, correctionShown: true })
  expectNoPageErrors(state)
})

test('a change that is not under 変わった所 (another record) leaves its row open', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, '架空製作所の案件の方に')
  await server(page, 'start')
  await server(page, 'elsewhere')
  await server(page, 'end', [])
  await expect(card(page).locator('[data-slot="amount"] details').first()).toHaveAttribute('open')
  await expect(card(page).locator('[data-slot="amount"]')).toContainText('研修導入（架空製作所）')
  await expect(card(page).locator('[data-slot="thanks"] details').first()).not.toHaveAttribute('open')
  await shot(page, '8-open')
})

test('what could not be corrected is in sight above the changes', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, '120万円にして、表紙の写真も替えて')
  await server(page, 'start')
  await server(page, 'end', ['資料の表紙の写真は、替えられませんでした'])
  await expect(card(page).getByRole('note').first()).toHaveText('直っていない所：資料の表紙の写真は、替えられませんでした')
  await expect(card(page).getByRole('note').first()).toBeVisible()
  await shot(page, '5-left')
})

test('left halfway: nothing to send, the words are still there to go on with, and it can be stopped', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, '120万円にして')
  await server(page, 'start')
  await server(page, 'break')
  await expect(line(page)).toHaveText('直しが途中で止まっています。前の内容は送れません')
  await expect(button(page, '確かめて送る')).toHaveCount(0)
  await button(page, '続きを直してもらう').click()
  await expect(card(page).getByLabel('どこを直しますか')).toHaveValue('120万円にして')
  await expect(button(page, '直すのをやめる')).toHaveCount(0)
  await shot(page, '6-halted')
  await button(page, '頼む').click()
  // The same correction goes on.
  expect(await server(page, 'asked')).toEqual([{ of: 'run-preview01', correction: 'run-preview02', words: '120万円にして', state: 'waiting' }])
  await button(page, '直すのをやめる').click()
  await expect(card(page).getByRole('note').first()).toContainText('途中で止めました')
  expect(await server(page, 'stops')).toEqual([['co-preview', 'fix:run-preview01', 'run-preview02']])
  await expect(button(page, '確かめて送る')).toBeVisible()
})

test('refused: the server\'s words, the member\'s own words kept, and the set still there to send', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, '120万円にして')
  await server(page, 'refuse', 'いま送っているものがあります。終わってから、もう一度押してください')
  await expect(card(page).getByRole('note').first()).toContainText('いま送っているものがあります')
  await expect(button(page, '確かめて送る')).toBeVisible()
  await button(page, 'AI に直してもらう').click()
  await expect(card(page).getByLabel('どこを直しますか')).toHaveValue('120万円にして')
})

test('started on the server but not here: the set is read again at once, and is not offered to send', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, '120万円にして')
  await server(page, 'givenBack')
  await expect(card(page).getByRole('note').first()).toContainText('まだ届いていません')
  await expect(button(page, '続きを直してもらう')).toBeVisible()
  await expect(button(page, '確かめて送る')).toHaveCount(0)
})

test('left halfway elsewhere: said, with an empty field', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'halted' })
  await button(page, '続きを直してもらう').click()
  await expect(card(page).getByLabel('どこを直しますか')).toHaveValue('')
})

test('the result does not fit what is sent: said, nothing to send, and it can be corrected again', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct' })
  await ask(page, 'Slack でも知らせて')
  await server(page, 'start')
  await server(page, 'lack')
  await server(page, 'end', [])
  await expect(line(page)).toHaveText('直しましたが、送る形にそろいませんでした。このままでは送れません')
  await expect(button(page, '確かめて送る')).toHaveCount(0)
  await shot(page, '7-lacking')
  await ask(page, 'メールだけにして')
  expect(await server(page, 'asked')).toEqual([{ of: 'run-preview02', correction: null, words: 'メールだけにして', state: 'waiting' }])
})

test('not reached: the reason is said, and what was unticked stays unticked when the screen is opened again', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'correct', homework: '1' })
  const box = card(page).getByRole('checkbox', { name: /1\/8 までに見積を送る/ })
  await box.uncheck()
  await ask(page, '120万円にして')
  await server(page, 'unreached')
  await expect(line(page)).toContainText('サーバーにつながらないため')
  await page.reload()
  await expect(box).not.toBeChecked()
  await expect(card(page).getByRole('checkbox', { name: /名簿をもらう/ })).toBeChecked()
})
