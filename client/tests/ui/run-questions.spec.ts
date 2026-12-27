// 「人に聞いて続ける」 (tests/run-questions-ui.tsx, tests/skill-layout-ui.tsx `decide=asks`; client/shared/run-questions.ts). Protects:
// the four situations of the work's person and the one asked each have one card with one main press; what was read is what is
// sent; what a person wrote is never lost to a refusal; long words and a narrow pane never push anything off the card.
// Pictures: ASK_SHOTS=<folder>.
import { test, expect, type Locator, type Page } from '@playwright/test'
import path from 'node:path'
import { expectNoPageErrors, openPreview } from './helpers'

const shot = async (what: Locator | Page, name: string) => { if (process.env.ASK_SHOTS) await what.screenshot({ path: path.join(process.env.ASK_SHOTS, `${name}.png`) }) }
const card = (page: Page) => page.getByRole('group', { name: 'AI からの質問' })
const pane = (page: Page) => page.locator('[data-shot]')
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true })
/** A press counts once its button has been in sight a moment (useSettledPress). */
const press = async (page: Page, name: string) => {
  await button(page, name).scrollIntoViewIfNeeded()
  await expect(button(page, name)).not.toHaveAttribute('aria-disabled', 'true')
  await button(page, name).click()
}
const calls = async (page: Page) => (await page.locator('#calls li').allInnerTexts()).map(t => (t.startsWith('{') ? JSON.parse(t) as unknown : t))
const names = (page: Page) => card(page).getByRole('button').allInnerTexts()
type Hooks = { refuse(said: string): void; elsewhere(): void; slowRead(): void; readsGo(): void; lostRead(): void; readAgain(): void; back(state: 'unknown' | 'not_mine'): void }
const hook = <K extends keyof Hooks>(page: Page, name: K, ...args: Parameters<Hooks[K]>) =>
  page.evaluate(([n, a]) => { (window as unknown as { __acbQuestion: Record<string, (...x: unknown[]) => void> }).__acbQuestion[n as string](...(a as unknown[])) }, [name, args] as const)
const QUESTION = '前回の研修で問題になったことは何でしたか？ 今回、気をつけることがあれば教えてください。'

test('ACB can ask: one press sends exactly what was read, then it waits, comes back, and is answered', async ({ page }) => {
  const errors = await openPreview(page, 'run-questions', { case: 'send' })
  await expect(card(page)).toContainText('田中 太郎さんに聞きたいことがあります')
  await expect(card(page).locator('[data-question]')).toHaveText(QUESTION)
  expect(await names(page)).toEqual(['聞く', '自分で答える', 'やめる'])
  await expect(card(page).getByRole('textbox')).toHaveCount(0)
  await shot(pane(page), '1-ask')
  await press(page, '聞く')
  await expect(card(page)).toContainText('田中 太郎さんに聞いています')
  expect(await calls(page)).toEqual([{ kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION }])
  expect(await names(page)).toEqual(['自分で答える', '取り下げる'])
  // What taking it back does is behind ［くわしく］, while it is what one expects.
  const stays = card(page).getByText('AI は仕事の続きをしません')
  await expect(stays).toBeHidden()
  await card(page).getByText('くわしく').click()
  await expect(stays).toBeVisible()
  await shot(pane(page), '5-waiting')
  await hook(page, 'back', 'unknown')
  await expect(card(page)).toContainText('田中 太郎さんは分からないとのことです')
  await button(page, '自分で答える').click()
  // Not heard from the one who does not know.
  await expect(card(page).getByRole('checkbox')).not.toBeChecked()
  await card(page).getByRole('textbox').fill('入口の段差です')
  await button(page, '答えを入れる').click()
  await expect(card(page)).toContainText('答えを入れました')
  expect((await calls(page)).at(-1)).toEqual({ kind: 'answerSelf', text: '入口の段差です', heard: false })
  await expect(card(page).getByRole('button')).toHaveCount(0)
  await shot(pane(page), '8-answered')
  expectNoPageErrors(errors)
})

test('ACB reminds the one asked: said in one line before it is sent, stopped with one press, and back with its person when no answer came', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'reminds' })
  await expect(card(page).locator('[data-reminders]')).toHaveText('返事が無い時は、3回まで ACB で知らせます')
  await shot(pane(page), 'r1-ask')
  await press(page, '聞く')
  await expect(card(page)).toContainText('田中 太郎さんに聞いています')
  expect(await calls(page)).toEqual([{ kind: 'send', to: { member: 'u-tanaka' }, question: QUESTION, reminders: true }])
  await expect(card(page).locator('[data-reminders]')).toHaveCount(0)
  expect(await names(page)).toEqual(['自分で答える', '知らせを止める', '取り下げる'])
  await shot(pane(page), 'r2-waiting')
  await press(page, '知らせを止める')
  await expect(button(page, '知らせを止める')).toHaveCount(0)
  await expect(card(page)).toContainText('田中 太郎さんに聞いています')
  expect((await calls(page)).at(-1)).toEqual({ kind: 'stopReminders' })
  await openPreview(page, 'run-questions', { case: 'unanswered' })
  await expect(card(page)).toContainText('田中 太郎さんから、まだ返事がありません')
  expect(await names(page)).toEqual(['自分で答える', '取り下げる'])
  await shot(pane(page), 'r3-unanswered')
})

test('ACB cannot ask: they ask by themselves, with the text to copy, and say whom they heard it from', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openPreview(page, 'run-questions', { case: 'yourself' })
  await expect(card(page)).toContainText('田中さんに聞いて、答えを入れてください')
  expect(await names(page)).toEqual(['文をコピー', '答えを入れる', 'やめる'])
  await expect(button(page, '答えを入れる')).toBeDisabled()
  await expect(card(page).getByLabel('田中さんから聞いた')).toBeChecked()
  await shot(pane(page), '2-ask-yourself')
  await button(page, '文をコピー').click()
  await expect(card(page)).toContainText('コピーしました')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(QUESTION)
  await card(page).getByRole('textbox').fill('録画が止まったそうです')
  await button(page, '答えを入れる').click()
  await expect(card(page)).toContainText('答えを入れました')
  expect(await calls(page)).toEqual([{ kind: 'answerSelf', text: '録画が止まったそうです', heard: true }])
})

test('their own answer is not said to be heard; the text is not offered when it may not be passed on, and nobody is named when nobody is', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'ownwords' })
  await expect(card(page)).toContainText('田中 太郎さんに自分の言葉で聞いて、答えを入れてください')
  expect(await names(page)).toEqual(['答えを入れる', 'やめる'])
  await shot(pane(page), '3-own-words')
  await card(page).getByRole('checkbox').uncheck()
  await card(page).getByRole('textbox').fill('資料にありました')
  await button(page, '答えを入れる').click()
  await expect.poll(() => calls(page)).toEqual([{ kind: 'answerSelf', text: '資料にありました', heard: false }])
  await openPreview(page, 'run-questions', { case: 'findout' })
  await expect(card(page)).toContainText('確かめて、分かったことを入れてください')
  expect(await names(page)).toEqual(['答えを入れる', 'やめる'])
  await expect(card(page).getByRole('checkbox')).toHaveCount(0)
  await shot(pane(page), '4-find-out')
  await press(page, 'やめる')
  await expect(card(page)).toContainText('聞くのをやめました')
})

test('back from the AI: what it asks of its person is in sight at once; on every other card it is behind ［くわしく］', async ({ page }) => {
  const words = card(page).getByText('先方の人事の方に')
  await openPreview(page, 'run-questions', { case: 'wentback' })
  await expect(words).toBeVisible()
  await shot(pane(page), '16-went-back')
  for (const which of ['findout', 'send']) {
    await openPreview(page, 'run-questions', { case: which })
    await expect(card(page).getByText('議事録を3件読み')).toBeHidden()
  }
})

test('［自分で答える］ instead of asking, and back; a question withheld can only be taken back', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'send' })
  await button(page, '自分で答える').click()
  await expect(card(page).getByRole('checkbox')).not.toBeChecked()
  expect(await names(page)).toEqual(['答えを入れる', '戻る'])
  await button(page, '戻る').click()
  await expect(button(page, '聞く')).toBeVisible()
  expect(await calls(page)).toEqual([])
  await openPreview(page, 'run-questions', { case: 'withheld' })
  await expect(card(page)).toContainText('この質問は使えません')
  await expect(card(page)).not.toContainText('田中')
  expect(await names(page)).toEqual(['取り下げる'])
  await press(page, '取り下げる')
  await expect(card(page)).toContainText('取り下げました')
})

test('the one asked answers, or hands it back, on one card', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'asked' })
  await expect(card(page)).toContainText('佐藤 花さんの AI からの質問です')
  expect(await names(page)).toEqual(['開く', '答える', '分からない', '自分の担当ではない'])
  await expect(button(page, '答える')).toBeDisabled()
  await shot(pane(page), '6-asked')
  await button(page, '開く').click()
  await card(page).getByRole('textbox').fill('音が出ませんでした')
  await button(page, '答える').click()
  await expect(card(page)).toContainText('答えを入れました')
  expect(await calls(page)).toEqual(['open task-visit001', { kind: 'answer', text: '音が出ませんでした' }])
  for (const [name, why] of [['分からない', 'unknown'], ['自分の担当ではない', 'not_mine']]) {
    await openPreview(page, 'run-questions', { case: 'asked' })
    await press(page, name)
    await expect(card(page)).toContainText('佐藤 花さんに戻しました')
    expect(await calls(page)).toEqual([{ kind: 'handBack', why }])
  }
  await openPreview(page, 'run-questions', { case: 'askedhidden' })
  await expect(card(page)).toContainText('ほかのメンバーの AI からの質問です')
  await expect(button(page, '開く')).toHaveCount(0)
})

test('wherever an answer is written, the card says to leave out personal data and who reads it later, once', async ({ page }) => {
  const NOTE = 'お客さまなどの個人情報は書かないでください。答えは、この仕事を見られる人と AI が、あとからも読めます'
  for (const [which, opens] of [['asked'], ['yourself'], ['ownwords'], ['findout'], ['send', '自分で答える'], ['open', '自分で答える']]) {
    await openPreview(page, 'run-questions', { case: which })
    if (opens) {
      await expect(card(page)).not.toContainText(NOTE)
      await button(page, opens).click()
    }
    await expect(card(page).getByRole('textbox')).toBeVisible()
    await expect(card(page).getByText(NOTE), which).toHaveCount(1)
  }
})

test('a click that was on its way when the card came up sends nothing, and says so', async ({ page }) => {
  for (const [which, name] of [['send', '聞く'], ['asked', '分からない'], ['open', '取り下げる']]) {
    await openPreview(page, 'run-questions', { case: which })
    await button(page, name).click({ force: true })
    await expect(card(page).getByRole('alert')).toContainText('まだ送っていません')
    expect(await calls(page), name).toEqual([])
  }
})

test('a press while the card is being read again goes, once, after it', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'asked' })
  await card(page).getByRole('textbox').fill('音が出ませんでした')
  await hook(page, 'slowRead')
  await button(page, '答える').click()
  await expect(card(page).getByRole('button', { name: '送っています…' })).toBeDisabled()
  expect(await calls(page)).toEqual([])
  await hook(page, 'readsGo')
  await expect(card(page)).toContainText('答えを入れました')
  expect(await calls(page)).toEqual([{ kind: 'answer', text: '音が出ませんでした' }])
})

test('a read that found no server says so until the next one that does; a refusal stays', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'yourself' })
  await card(page).getByRole('textbox').fill('書きかけの答え')
  await hook(page, 'lostRead')
  await expect(card(page).getByRole('alert')).toContainText('つながりませんでした')
  await hook(page, 'readAgain')
  await expect(card(page).getByRole('alert')).toHaveCount(0)
  await expect(card(page).getByRole('textbox')).toHaveValue('書きかけの答え')
  await hook(page, 'refuse', 'いまは入れられません')
  await button(page, '答えを入れる').click()
  await hook(page, 'readAgain')
  await page.waitForTimeout(200)
  await expect(card(page).getByRole('alert')).toHaveText('いまは入れられません')
})

test('refused, or answered elsewhere while it was being written: it says so, and what was written stays', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'yourself' })
  await card(page).getByRole('textbox').fill('書きかけの答え')
  await hook(page, 'refuse', 'いまは入れられません')
  await button(page, '答えを入れる').click()
  await expect(card(page).getByRole('alert')).toHaveText('いまは入れられません')
  await expect(card(page).getByRole('textbox')).toHaveValue('書きかけの答え')
  await hook(page, 'elsewhere')
  await expect(card(page)).toContainText('この質問は、もうここにはありません')
  await expect(card(page)).toContainText('書きかけの答え')
  await expect(card(page).getByRole('alert')).toHaveCount(0)
  await expect(card(page).getByRole('button')).toHaveCount(0)
  await shot(pane(page), '9-gone')
})

test('long words in a narrow pane stay inside the card, every button in reach', async ({ page }) => {
  for (const which of ['send', 'yourself', 'open', 'notmine', 'asked']) {
    await openPreview(page, 'run-questions', { case: which, long: '1', width: '300' })
    const box = (await card(page).boundingBox())!
    for (const b of await card(page).getByRole('button').all()) {
      const at = (await b.boundingBox())!
      expect(at.x >= box.x && at.x + at.width <= box.x + box.width + 1, `${which}: ${await b.innerText()}`).toBe(true)
    }
    expect(await card(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1), which).toBe(true)
    if (which === 'yourself' || which === 'asked') await shot(pane(page), `10-narrow-${which}`)
  }
})

test('it came back: its person asks another in the same place, and only then', async ({ page }) => {
  const errors = await openPreview(page, 'run-questions', { case: 'notmine' })
  const choose = card(page).getByRole('combobox', { name: 'ほかの人に聞く…' })
  // Nobody is asked twice, and not oneself.
  expect(await choose.locator('option').allInnerTexts()).toEqual(['ほかの人に聞く…', '鈴木 健', '伊藤 めぐみ'])
  // As light as the first ［聞く］: nothing to write in before ［自分で答える］.
  expect(await names(page)).toEqual(['自分で答える', '取り下げる'])
  await expect(card(page).getByRole('textbox')).toHaveCount(0)
  await expect(card(page).getByRole('checkbox')).toHaveCount(0)
  await shot(pane(page), '11-came-back')
  await choose.selectOption('鈴木 健')
  await expect(card(page)).toContainText('鈴木 健さんに聞きたいことがあります')
  await expect(card(page).locator('[data-question]')).toHaveText(QUESTION)
  expect(await names(page)).toEqual(['聞く', '戻る'])
  expect(await calls(page)).toEqual([])
  await shot(pane(page), '12-ask-another')
  await button(page, '戻る').click()
  await expect(card(page)).toContainText('田中 太郎さんの担当ではないとのことです')
  await choose.selectOption('鈴木 健')
  await press(page, '聞く')
  await expect(card(page)).toContainText('聞きました')
  expect(await calls(page)).toEqual([{ kind: 'sendTo', member: 'u-suzuki', question: QUESTION }])
  // Not while ACB can take it to whom the AI named, or it is with somebody.
  for (const [which, there] of [['send', 0], ['open', 0], ['withheld', 0], ['asked', 0], ['findout', 1]] as const) {
    await openPreview(page, 'run-questions', { case: which })
    await expect(card(page).getByRole('button').first(), which).toBeVisible()
    await expect(choose, which).toHaveCount(there)
  }
  expectNoPageErrors(errors)
})

test('nobody is left to ask: ［自分で答える］ is the main press; ［取り下げる］ that sets the AI going again says so in sight', async ({ page }) => {
  await openPreview(page, 'run-questions', { case: 'nobody' })
  await expect(card(page).getByRole('combobox')).toHaveCount(0)
  expect(await names(page)).toEqual(['自分で答える', '取り下げる'])
  await button(page, '自分で答える').click()
  await card(page).getByRole('textbox').fill('資料にありました')
  await button(page, '答えを入れる').click()
  await expect.poll(() => calls(page)).toEqual([{ kind: 'answerSelf', text: '資料にありました', heard: false }])
  await openPreview(page, 'run-questions', { case: 'handedover' })
  await expect(card(page).getByText('取り下げると、AI が仕事の続きを進めます')).toBeVisible()
  await expect(card(page).getByText('くわしく')).toHaveCount(0)
})

test('the question is the largest text on its card, short or long', async ({ page }) => {
  const size = (what: Locator) => what.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  for (const long of [{}, { long: '1' }]) for (const [which, line] of [['send', '聞きたいことがあります'], ['notmine', '担当ではないとのことです'], ['asked', 'AI からの質問です']]) {
    await openPreview(page, 'run-questions', { case: which, ...long } as Record<string, string>)
    expect(await size(card(page).locator('[data-question]')), which).toBeGreaterThan(await size(card(page).getByText(line)))
  }
})

// Whichever 受け箱 the member has: its notice opens the question's own card, and one press there ends it everywhere.
for (const [shape, params] of [['today’s 受け箱', { questions: '1' }], ['the new 受け箱', { decide: 'asks' }]] as Array<[string, Record<string, string>]>) {
  const start = (page: Page) => openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', ...params })
  const clicked = (page: Page, id: string) => page.evaluate(q => (window as unknown as { __acbLayout: { questionNoticeClicked(id: string): void } }).__acbLayout.questionNoticeClicked(q), id)
  const name = shape === 'the new 受け箱' ? 'new' : 'today'
  const place = (page: Page, id: string) => page.locator(`[data-destination-strip] [data-destination="${id}"]`)
  const beside = (page: Page) => page.locator('[data-inbox-beside="question"]')

  test(`${shape}, the one asked: the notice opens the card; the やること list has the same question, and both are gone once answered`, async ({ page }) => {
    const errors = await start(page)
    await place(page, 'tasks').click()
    const line = page.locator('[data-asked-questions] li')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('佐藤 花さんの AI からの質問です')
    await expect(line.getByRole('checkbox')).toHaveCount(0)
    await shot(page, `13-${name}-tasks`)
    await line.getByRole('button').click()
    await expect(beside(page).getByRole('button', { name: '答える', exact: true })).toBeVisible()
    await place(page, 'tasks').click()
    await clicked(page, 'rq-9')
    await expect(beside(page)).toContainText('佐藤 花さんの AI からの質問です')
    await shot(page, `14-${name}-asked`)
    await beside(page).getByRole('textbox').fill('音が出ませんでした')
    await beside(page).getByRole('button', { name: '答える', exact: true }).click()
    await expect(beside(page)).toContainText('答えを入れました')
    await place(page, 'tasks').click()
    await expect(line).toHaveCount(0)
    await place(page, 'inbox').click()
    await expect(page.getByText('佐藤 花さんの AI からの質問です')).toHaveCount(0)
    expectNoPageErrors(errors)
  })

  test(`${shape}, the work’s person: the notice opens the card, the work’s page has it too, and it is sent from there`, async ({ page }) => {
    const errors = await start(page)
    await place(page, 'inbox').click()
    await clicked(page, 'rq-1')
    await expect(beside(page)).toContainText('田中 太郎さんに聞きたいことがあります')
    await shot(page, `15-${name}-person`)
    await page.evaluate(() => (window as unknown as { __acbLayout: { macNotificationClicked(id: string): void } }).__acbLayout.macNotificationClicked('task-aaaaaa1'))
    const work = page.locator('[data-work-card]')
    await expect(work).toContainText('田中 太郎さんに聞きたいことがあります')
    await press(page, '聞く')
    await expect(work).toContainText('田中 太郎さんに聞いています')
    // One question in one place of 受け箱: お知らせ does not repeat what 決めること has.
    await expect(page.getByText('AI が田中 太郎さんに聞きたいことがあります')).toHaveCount(0)
    expectNoPageErrors(errors)
  })
}

test('on the main screen: 決めること has what is to be done, in its count; what a colleague has is under it, uncounted', async ({ page }) => {
  const errors = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: 'asks' })
  const place = page.locator('[data-destination-strip] [data-destination="inbox"]')
  await expect(place.locator('[data-decide-count]')).toHaveText('5')
  await place.click()
  const list = page.locator('[data-inbox-place="decide"]')
  await expect(list.locator('[data-decide-row="question:rq-9"]')).toContainText('答える')
  await expect(list.locator('[data-decide-row="question:rq-1"]')).toContainText('確かめて聞く')
  await expect(list.locator('[data-questions-away] li')).toHaveCount(1)
  await expect(list.locator('[data-questions-away]')).toContainText('さくら商事 見積の準備原 進さんに聞いています')
  await list.locator('[data-decide-row="question:rq-9"] button').click()
  await expect(page.locator('[data-inbox-beside="question"]').getByRole('button', { name: '答える', exact: true })).toBeVisible()
  await shot(page, '7-main-asked')
  // The work's own page has its question at the top; sent there, it goes under the list.
  await list.locator('[data-decide-row="question:rq-1"] button').click()
  await expect(card(page)).toContainText('田中 太郎さんに聞きたいことがあります')
  await expect(page.getByText('読み込んでいます')).toHaveCount(0)
  await shot(page, '7-main-work')
  await press(page, '聞く')
  await expect(card(page)).toContainText('聞いています')
  await expect(list.locator('[data-questions-away] li')).toHaveCount(2)
  await expect(place.locator('[data-decide-count]')).toHaveText('4')
  await expect(list.locator('[data-decide-row="question:rq-1"]')).toHaveCount(0)
  // Taken back: the page says what became of it, though the list no longer names it.
  await press(page, '取り下げる')
  await expect(list.locator('[data-questions-away] li')).toHaveCount(1)
  await expect(card(page)).toContainText('取り下げました')
  expectNoPageErrors(errors)
})
