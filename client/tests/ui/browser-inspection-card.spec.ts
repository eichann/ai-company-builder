// 「ブラウザ操作」's inspection card (tests/browser-inspection-card-ui.html; agent-browser.md "The inspection in the chat").
// Guards: each check shows its own mark — ✓ only for ok, ✗ with the fields that made it, 「読み取れませんでした」 for what
// could not be read (never ✓) —; a value not read reads 「読み取れませんでした」, never a stand-in; the site's notes always
// show; the card has nothing to press (an inspection only reads); after a restart or in another window it says so plainly.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
const q = (o: Record<string, string> = {}) => (process.env.THEME ? { ...o, theme: process.env.THEME } : o)
const cardOf = (page: import('@playwright/test').Page) => page.getByRole('group', { name: '流入経路を点検する' })

test('all ✓: every check marked ✓, the values the site showed, the shared-action note; nothing to press', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q())
  const card = cardOf(page)
  await expect(card).toContainText('点検した項目は、すべて確かめられました。')
  await expect(card).toContainText('サイトから読み取った情報（相談の AI には渡していません）')
  await expect(card).toContainText('見本セミナー 第2回の申し込み')
  await expect(card).toContainText('https://example.invalid/follow/preview-2')
  const checks = card.locator('li[data-mark]')
  await expect(checks).toHaveCount(5)
  await expect(card.locator('li[data-mark="ok"]')).toHaveCount(5)
  for (const li of await checks.all()) await expect(li).toContainText('✓')
  await expect(card).toContainText('アクションは、ほかの流入経路と共有されていることがあります。')
  await expect(card.getByRole('button')).toHaveCount(0)
  // No row says who checked it here, so no explanation of those marks either.
  await expect(card.locator('[data-checked-by-note]')).toHaveCount(0)
  if (SCREENSHOTS) await card.screenshot({ path: `${SCREENSHOTS}/inspection-all-ok.png` })
  expectNoPageErrors(state)
})

test('an aside is under ［くわしく］ alone, not among what the card says at once', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ aside: '1' }))
  const aside = cardOf(page).getByText('AI が中を読めない枠（別の画面を埋め込んだ所）が2個ありました')
  await expect(cardOf(page)).toContainText('点検した項目は、すべて確かめられました。')
  await expect(aside).toBeHidden()
  await cardOf(page).locator('summary').last().click()
  await expect(aside).toBeVisible()
  expectNoPageErrors(state)
})

test('a ✗: that check alone is ✗ with the field that made it; the others stay ✓', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ state: 'ng' }))
  const card = cardOf(page)
  await expect(card).toContainText('確かめで違いが見つかりました')
  const ng = card.locator('li[data-mark="ng"]')
  await expect(ng).toHaveCount(1)
  await expect(ng).toContainText('✗')
  await expect(ng).toContainText('つけるタグ')
  await expect(ng).not.toContainText('✓')
  await expect(card.locator('li[data-mark="ok"]')).toHaveCount(4)
  expectNoPageErrors(state)
})

test('not read: the row and the check say 「読み取れませんでした」, never ✓ or a stand-in value', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ state: 'not_read' }))
  const card = cardOf(page)
  await expect(card).toContainText('読み取れなかったものがあります。')
  await expect(card.locator('[data-value="unreadable"]')).toHaveCount(2)
  for (const v of await card.locator('[data-value="unreadable"]').all()) await expect(v).toHaveText('読み取れませんでした')
  const unread = card.locator('li[data-mark="unreadable"]')
  await expect(unread).toHaveCount(1)
  await expect(unread).toContainText('読み取れませんでした')
  await expect(unread).not.toContainText('✓')
  await expect(card).not.toContainText('preview-2')
  expectNoPageErrors(state)
})

test('after a restart or in another window: one plain sentence, no value', async ({ page }) => {
  for (const [s, text] of [['gone', 'このアプリを開き直したので消えました'], ['other-window', 'メインの窓の相談で開いてください']] as const) {
    const state = await openPreview(page, 'browser-inspection-card', q({ state: s }))
    const card = page.getByRole('group', { name: '点検のカード' })
    await expect(card).toContainText(text)
    await expect(card).not.toContainText('見本セミナー')
    expectNoPageErrors(state)
  }
})

test('a write run\'s card: the plan shows the key values read and ［任せる］／［やめる］; after ［任せる］ it moves on by itself to the after-read card with who checked each item', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1' }))
  const card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業' })
  await expect(card).toContainText('AI がサイトで読んだ値（機械では確かめていません）')
  await expect(card).toContainText('秋のクーポン（番号 3001）')
  await expect(card.getByRole('button', { name: 'やめる' })).toBeVisible()
  await card.getByRole('button', { name: '任せる' }).click()
  // Nothing else is pressed: the card reads main again until the run settled.
  const after = page.getByRole('group', { name: 'AI がサイトで書いたこと' })
  // What came out otherwise is in sight with who checked it; the whole reading back is one press away.
  await expect(card.getByRole('note').filter({ hasText: '「前の回」と違う項目があります。意図した変更か確かめてください。' })).toBeVisible({ timeout: 10_000 })
  await expect(after).toBeHidden()
  // What was sent and does not stand there: with the whole reading back, not a warning on every card.
  const notShown = card.getByText('「memo」は、送った値と同じ形では画面に出ていないので、確かめていません。')
  await expect(notShown).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(after).toBeVisible()
  await expect(notShown).toBeVisible()
  await expect(after.locator('[data-checked-by="machine"]')).toContainText('機械で確かめた')
  await expect(after.locator('[data-checked-by="ai"]')).toContainText('AI が確かめた')
  await expect(after.locator('[data-checked-by="none"]')).toContainText('確かめていない')
  await expect(after).toContainText('「前の回」と違う項目があります。意図した変更か確かめてください。')
  await expect(after.locator('[data-checked-by="ai"]')).toContainText('秋のクーポン')
  await expect(card.getByRole('button', { name: '任せる' })).toHaveCount(0)
  // What the three marks mean: said once, folded (never a warning box on every card).
  await expect(after.locator('[data-checked-by-note]')).toHaveCount(1)
  await expect(after.locator('[data-checked-by-note] p')).toBeHidden()
  expectNoPageErrors(state)
})

// ── The stopped card asks one thing (agent-browser.md "The stopped card asks one thing"; owner 2026-11-27: the operator's
// question sat in the folded memo, the reason showed three times and nothing could answer it) ──────────────────────────
const QUESTION = '同じ名前のタグ「見本セミナー参加」がもうあります。そのタグを使ってよいですか？'
const said = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said)
const calls = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)

for (const stop of ['decide', 'work'] as const) {
  test(`a stopped ${stop === 'work' ? 'write run' : 'preview'}: 「決めてほしいこと」 is the first line, the reason once, no empty 「サイトから読み取った情報」; ［そのまま進める］ sends the member's own message and nothing else`, async ({ page }) => {
    const state = await openPreview(page, 'browser-inspection-card', q({ stop }))
    const card = page.getByRole('group', { name: stop === 'work' ? 'ブラウザ操作：AI が書く作業' : 'ブラウザ操作：AI が書く作業の下見', exact: true })
    const ask = card.locator('[data-stop-ask]')
    await expect(card.getByText('決めてほしいこと', { exact: true })).toBeVisible()
    await expect(ask).toContainText(QUESTION)
    // The first thing after the title row: nothing sits between them.
    expect(await card.evaluate(el => el.firstElementChild?.nextElementSibling?.hasAttribute('data-stop-ask') ?? false)).toBe(true)
    // The screen the operator stopped on, beside the question (agent-browser.md "The stopped card shows the screen").
    await expect(ask.getByRole('img', { name: '止まったときの画面（ブラウザ操作の係の AI が見ていたもの）' })).toHaveCount(1)
    // The reason once (the memo's line with the very same words is not repeated either).
    await expect(card.getByText('本人に決めてほしいことがある', { exact: false })).toHaveCount(1)
    await card.getByText('くわしく', { exact: true }).click()
    await card.getByText('係の AI のメモを見る').click()
    const row = card.locator('li', { hasText: 'まとめて入力' })
    await expect(row).toContainText('12個のうち、入っているのを確かめたのは3個です。「色」は、文字が途中で切れたので止まりました')
    await expect(row).toContainText('うち1個は、入れた文字と違う形になっています')
    await expect(row).toContainText('入れた欄：会社名、金額、名前のない欄')
    await expect(row).toContainText('入れた後に、消えたか変わった欄：住所')
    await expect(row).toContainText('入ったか確かめられなかった欄：電話')
    await expect(card.locator('li', { hasText: '「電話」' })).toContainText('この時、画面には値がありましたが、サイトに保存されたかは分かりませんでした')
    await expect(card.locator('[data-trail-stop]')).toHaveCount(0)
    await expect(card).not.toContainText('サイトから読み取った情報')
    await expect(card).not.toContainText('読み取れませんでした')
    await expect(card).not.toContainText('機械で確かめた値ではありません')
    await expect(card.locator('[data-checked-by-note]')).toHaveCount(0)
    // A stop before any write leaves no empty inner card behind.
    await expect(page.getByRole('group', { name: 'AI がサイトで書いたこと' })).toHaveCount(0)
    if (SCREENSHOTS) await card.screenshot({ path: `${SCREENSHOTS}/stopped-${stop}.png` })
    // The site's window from the card: the window only, no answer.
    await ask.getByRole('button', { name: 'サイトの窓を開く' }).click()
    expect(await calls(page)).toEqual(['openBrowserSite shop.example.test'])
    expect(await said(page)).toEqual([])
    await card.getByRole('button', { name: 'そのまま進める' }).click()
    const id = stop === 'work' ? `bf_${'5d'.repeat(16)}` : `bo_${'5d'.repeat(16)}`
    // Fixed plain words only, in the member's own bubble: no card number, no tool word, never the operator's question
    // (main finds the card pressed in this consultation).
    await expect(ask).toContainText('相談に返事を送りました。')
    expect(await said(page)).toEqual(['［そのまま進める］を押しました。止まったところから、同じ頼みをもう一度進めてください。'])
    expect((await said(page)).join('').includes('見本セミナー参加')).toBe(false)
    await expect(card.getByRole('button', { name: 'そのまま進める' })).toHaveCount(0)
    // The answer is kept in main for that card; no new way to the site: no run, cancel, confirm or window call.
    expect(await calls(page)).toEqual(['openBrowserSite shop.example.test', `decideBrowserStop ${id} proceed`])
    expectNoPageErrors(state)
  })
}

test('a write run that already sent a write: the question still first, but no answer buttons (a new run would start over); the sent write is listed', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'wrote' }))
  const card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業', exact: true })
  await expect(card.getByText('決めてほしいこと', { exact: true })).toBeVisible()
  await expect(card.locator('[data-stop-ask]')).toContainText(QUESTION)
  await expect(card.locator('[data-stop-ask]')).toContainText('どうするかは、相談で頼み直してください')
  await expect(card.getByRole('button', { name: /そのまま進める|やめる/ })).toHaveCount(0)
  await expect(card).toContainText('済んだこと')
  await expect(card.getByText('POST /tags').first()).toBeVisible()
  expect(await said(page)).toEqual([])
  if (SCREENSHOTS) await card.screenshot({ path: `${SCREENSHOTS}/stopped-wrote.png` })
  expectNoPageErrors(state)
})

for (const stop of ['choose', 'write-in', 'decide', 'work', 'wrote', 'login', 'look', 'resume', 'blocked', 'fix', 'doubt', 'doubt-later']) {
  test(`the buttons on a stopped card are exactly those the consultation AI is told of (${stop})`, async ({ page }) => {
    await openPreview(page, 'browser-inspection-card', q({ stop }))
    await expect(page.locator('[role="status"]').first()).toBeVisible()
    const told = await page.evaluate(() => (window as unknown as { __buttons: string[] }).__buttons)
    expect(told.length).toBe({ choose: 3, 'write-in': 4, decide: 3, work: 3, fix: 2, doubt: 3 }[stop] ?? 1)
    // An option is its own button (the page's words, never among what the AI is told); ［答える］ stands once a line is written.
    if (stop === 'write-in') return
    if (stop === 'choose') { await expect(page.getByRole('button', { name: '銀行振込' })).toBeVisible(); return }
    await expect(page.getByRole('group').getByRole('button')).toHaveText(told)
  })
}

test('a question with options: one press on an option answers, the member\'s message holds neither the answer nor the question', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'choose' }))
  const ask = page.locator('[data-stop-ask]')
  await expect(ask).toContainText('サイトを操作中の AI')
  await expect(ask).toContainText('返事を待っています（15:30 まで）')
  await expect(ask).toContainText('パスワードや確認コードは入れないでください')
  await expect(ask.getByRole('button', { name: 'そのまま進める' })).toHaveCount(0)
  await expect(ask.getByRole('button', { name: '答える' })).toBeDisabled()
  if (SCREENSHOTS) await ask.screenshot({ path: `${SCREENSHOTS}/stopped-choose.png` })
  await ask.getByRole('button', { name: '法人カード' }).click()
  await expect(ask).toContainText('相談に返事を送りました。')
  expect(await calls(page)).toEqual([`decideBrowserStop bo_${'5d'.repeat(16)} answer:法人カード`])
  expect(await said(page)).toEqual(['サイトを操作中の AI の質問に、カードで答えました。同じ頼みをもう一度進めてください。'])
  expectNoPageErrors(state)
})

test('a question with no options: ［そのまま進める］ until a line is written, then ［答える］ (Enter too) sends it', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'write-in' }))
  const ask = page.locator('[data-stop-ask]')
  await expect(ask.getByRole('button', { name: 'そのまま進める' })).toBeVisible()
  await ask.getByRole('textbox', { name: 'ほかの答え' }).fill('架空 花子')
  await expect(ask.getByRole('button', { name: 'そのまま進める' })).toHaveCount(0)
  await ask.getByRole('textbox', { name: 'ほかの答え' }).press('Enter')
  await expect(ask).toContainText('相談に返事を送りました。')
  expect(await calls(page)).toEqual([`decideBrowserStop bo_${'5d'.repeat(16)} answer:架空 花子`])
  expectNoPageErrors(state)
})

test('［やめる］ on a stopped preview sends fixed words as the member\'s own message, once', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'decide' }))
  const card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業の下見' })
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('button', { name: /そのまま進める|やめる/ })).toHaveCount(0)
  expect(await said(page)).toEqual(['ブラウザ操作の係の AI が止まった作業は、ここでやめます。続けないでください。'])
  expect(await calls(page)).toEqual([`decideBrowserStop bo_${'5d'.repeat(16)} stop`])
  expectNoPageErrors(state)
})

test('a stop without a question: its fixed words first, only the next step\'s button (login: ［開いてログインする］; otherwise none)', async ({ page }) => {
  let state = await openPreview(page, 'browser-inspection-card', q({ stop: 'login' }))
  let card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業の下見' })
  await expect(card.locator('[role="status"]').first()).toContainText('サイトのログインが切れていました')
  await expect(card.locator('[data-stop-ask]')).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'そのまま進める' })).toHaveCount(0)
  await card.getByRole('button', { name: '開いてログインする' }).click()
  expect(await calls(page)).toEqual(['openBrowserSite shop.example.test'])
  expect(await said(page)).toEqual([])
  await expect(card.getByText('ログインしてから、相談でもう一度頼んでください。')).toBeVisible()
  expectNoPageErrors(state)
  state = await openPreview(page, 'browser-inspection-card', q({ stop: 'blocked' }))
  card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業の下見' })
  await expect(card.locator('[role="status"]')).toContainText('画面が先に進めませんでした')
  await expect(card.getByRole('button', { name: /そのまま進める|やめる|開いてログインする/ })).toHaveCount(0)
  // Nothing to answer, but the site it stopped in is one press away.
  await card.getByRole('button', { name: '見る', exact: true }).click()
  expect(await calls(page)).toEqual(['openBrowserSite shop.example.test'])
  expectNoPageErrors(state)
})

// D-2 (owner 12-23): coming back while the site's window is still on its sign-in page keeps the card waiting with one line
// and offers ［ログインが済んだので続ける］ (a site may keep its address after sign-in); that press sends the continuation once.
test('the login that ran out at a send: ［開いてログインする］ with "look and answer", never "ask again" (it may be there already), and coming back sends nothing', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ stop: 'look' }))
  const ask = page.locator('[data-login-ask]')
  await expect(ask).toContainText('入っているかを見てください')
  await expect(ask).not.toContainText('もう一度頼んで')
  await ask.getByRole('button', { name: '開いてログインする' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => calls(page)).toEqual(['openBrowserSite shop.example.test'])
})

test('a login card the member came back to too early: the line says the window is still on the sign-in page, and ［ログインが済んだので続ける］ goes on', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'resume', still: '1' }))
  const card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業の下見' })
  const goOn = card.getByRole('button', { name: 'ログインが済んだので続ける' })
  await expect(goOn).toHaveCount(0)
  await card.getByRole('button', { name: '開いてログインする' }).click()
  await expect.poll(() => calls(page)).toEqual([`decideBrowserStop bo_${'5d'.repeat(16)} login`, 'openBrowserSite shop.example.test'])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card.getByText('サイトの窓は、まだログインの画面のままです。ログインを済ませてから、ACB の画面に戻ってください。')).toBeVisible()
  await expect(goOn).toBeVisible()
  expect(await said(page)).toEqual([])
  await card.screenshot({ path: test.info().outputPath(`login-still-${process.env.THEME ?? 'light'}.png`) })
  await goOn.click()
  await expect(card.getByRole('status').filter({ hasText: '続きから再開しています。' })).toBeVisible()
  await expect(goOn).toHaveCount(0)
  expect(await said(page)).toEqual(['shop.example.test のログインの画面から ACB に戻りました。さっきの頼みを、続きから進めてください。'])
  const id = `bo_${'5d'.repeat(16)}`
  expect(await calls(page)).toEqual([`decideBrowserStop ${id} login`, 'openBrowserSite shop.example.test', `decideBrowserStop ${id} returned`, `decideBrowserStop ${id} signedIn`])
  expectNoPageErrors(state)
})

// ログインで止まったら続きから (design memo 12-23, choice A): ［開いてログインする］, then coming back to ACB sends the fixed
// plain words (the site's name, no card id or tool word) once — the member's own act; nothing before they left and came back.
test('a login stop of a run that wrote nothing: ［開いてログインする］, and coming back to ACB sends the continuation once', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ stop: 'resume' }))
  const card = page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業の下見' })
  await expect(card.getByText('ログインしたら ACB の画面に戻ってください。続きから再開します。')).toBeVisible()
  await expect(card.getByText('ID とパスワードは、相談に書かず、サイトの窓に直接入れてください。')).toBeVisible()
  await expect(card.getByRole('button', { name: '開いてログインする' })).toBeInViewport({ ratio: 1 })
  await card.screenshot({ path: test.info().outputPath('login-ask.png') })
  await card.getByRole('button', { name: '開いてログインする' }).click()
  // The wait is kept in main before the window opens; nothing is sent until the member comes back.
  await expect.poll(() => calls(page)).toEqual([`decideBrowserStop bo_${'5d'.repeat(16)} login`, 'openBrowserSite shop.example.test'])
  expect(await said(page)).toEqual([])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card.getByRole('status').filter({ hasText: '続きから再開しています。' })).toBeVisible()
  const id = `bo_${'5d'.repeat(16)}`
  expect(await said(page)).toEqual(['shop.example.test のログインの画面から ACB に戻りました。さっきの頼みを、続きから進めてください。'])
  // Once: leaving and coming back again sends nothing more.
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')) })
  expect(await said(page)).toHaveLength(1)
  expect(await calls(page)).toEqual([`decideBrowserStop ${id} login`, 'openBrowserSite shop.example.test', `decideBrowserStop ${id} returned`])
  expectNoPageErrors(state)
})

test('the plan before ［任せる］: what the write carries is in sight, its address one press away', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', { frame: '1' })
  await expect(page.getByText('書く先の決まった項目：status=公開')).toBeVisible()
  const address = page.getByText('書く先：/coupons に送る')
  await expect(address).toBeHidden()
  await page.getByText('くわしく', { exact: true }).click()
  await expect(address).toBeVisible()
})

// How a write run ended (`?frame=1&result=…`): what the member must know stands in sight, what they may look up is folded.
const ended = (page: import('@playwright/test').Page) => page.getByRole('group', { name: 'ブラウザ操作：AI が書く作業', exact: true })

test('sent, with a number from the site: the number stands large, said to be the site\'s; how it was done is one press away', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'receipt' }))
  const card = ended(page)
  await expect(card.getByText('PY-0312')).toBeVisible()
  await expect(card.getByText('サイトが答えた番号')).toBeVisible()
  await expect(card.getByText('23,100 円')).toBeVisible()
  await expect(card.getByRole('note')).toHaveCount(0)
  await expect(card.getByText('読み書きするアドレス')).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(card.getByText('読み書きするアドレス')).toBeVisible()
  expectNoPageErrors(state)
})

test('never quietly done: a value that differs, one nobody read back and a write in doubt each say so before anything is opened', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'differ' }))
  await expect(ended(page).getByRole('note')).toContainText('違う項目があります')
  await expect(ended(page).getByText('231,000円').first()).toBeVisible()
  await expect(ended(page).getByText('比べた値：23,100円')).toBeVisible()
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'unread' }))
  await expect(ended(page).getByRole('note')).toContainText('確かめられませんでした')
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'unknown' }))
  await expect(ended(page).getByText('届いたか分かりません', { exact: true })).toBeVisible()
  await expect(ended(page).getByRole('note')).toContainText('二重になるおそれがあります')
  // Which write ［済んでいた］ is about.
  await expect(ended(page).getByText('送る：/payments', { exact: true })).toBeVisible()
})

test('two more writes in doubt: ［済んでいた］ names the one it answers, and the others stand apart, in sight', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'unknown', two: '1' }))
  const list = (heading: string) => ended(page).locator('div', { has: page.getByText(heading, { exact: true }) }).last().getByRole('listitem')
  await expect(list('確かめる書き込み')).toHaveText(['送る：/payments'])
  await expect(list('ほかの、届いたか分からない書き込み')).toHaveText(['送る：/receipts', '送る：/payments'])
  await expect(list('ほかの、届いたか分からない書き込み').first()).toBeVisible()
})

test('one of two writes in doubt answered: that the other is still not known stands in sight', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'answered' }))
  await expect(ended(page).getByRole('note')).toContainText('届いたか分からない書き込みが 1 件あります')
})

test('an amount read on another site and sent as an amount is written as one after the run too', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'receipt', carried: 'money' }))
  await expect(ended(page).locator('[data-carried-values]').getByText('88,000 円', { exact: true })).toBeVisible()
  await expect(ended(page).locator('[data-carried-values]').getByText('RG-2043', { exact: true })).toBeVisible()
})

test('a write outside the promise: where it goes and what is written are in sight before ［書いてよい］; ［書かない］ says no', async ({ page }) => {
  for (const [name, call] of [['書いてよい', 'allowBrowserWrite 4 true'], ['書かない', 'allowBrowserWrite 4 false']] as const) {
    await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: '1' }))
    const card = page.locator('[data-promise-ask]')
    await expect(card.getByText('この書き込みをしてよいですか？')).toBeVisible()
    await expect(card.getByRole('note').getByText('状態：公開')).toBeVisible()
    await expect(card.getByText('shop.example.test', { exact: true })).toBeVisible()
    await expect(card.getByText('この作業の約束にない書き込みです。')).toBeVisible()
    await card.getByRole('button', { name }).click()
    await expect.poll(() => calls(page)).toEqual([call])
  }
})

test('a value nobody was shown: one line, and the value seen beside the one that goes; the rest is folded', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: 'unseen' }))
  const card = page.locator('[data-promise-ask]')
  await expect(card.getByText('金額が、見せた値と違います', { exact: true })).toBeVisible()
  await expect(card.getByText('12,000 → 120,000', { exact: true })).toBeVisible()
  await expect(card.getByText('/coupons/3001')).toBeHidden()
  await expect(card.getByText('この作業の約束にない書き込みです。')).toHaveCount(0)
  await card.getByRole('button', { name: '書いてよい' }).click()
  await expect.poll(() => calls(page)).toEqual(['allowBrowserWrite 4 true'])
})

test('values no other was shown of are asked about in one press, and never said to differ', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', ask: 'new' }))
  const card = page.locator('[data-promise-ask]')
  await expect(card.getByText('まだお見せしていない値があります', { exact: true })).toBeVisible()
  await expect(card.getByText('在庫が少ないため', { exact: true })).toBeVisible()
  await expect(card.getByText('印を外しました', { exact: true })).toBeVisible()
  await expect(card.getByText(/違います/)).toHaveCount(0)
  await card.getByRole('button', { name: '書いてよい' }).click()
  await expect.poll(() => calls(page)).toEqual(['allowBrowserWrite 4 true'])
})

test('a write that ended otherwise and asks to mend the draft has one main button', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ frame: '1', result: 'differ', fix: '1' }))
  await expect(ended(page).locator('[data-fix-draft]')).toBeVisible()
  await expect(ended(page).locator('button.bg-primary')).toHaveCount(1)
})
