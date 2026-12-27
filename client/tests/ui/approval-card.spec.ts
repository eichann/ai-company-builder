// The chat's approval card (tests/approval-card-ui.tsx, client/shared/approvals.ts): drawn by
// the app from the request the server answers (laid out to decide: owner decision 2026-11-28, 12番 案A). Guards: 「承認する」 sends the hash of the content the
// card shows (the server acts only when it is still the content it holds) with the reason the
// approver may edit; someone who may not approve gets no approve button; no jargon on the card.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

// A press whose answer never came (owner 2026-11-28, outside UX review): the card reads the server again by itself, and while
// it cannot it says so beside the card with ［結果を確かめる］ — never 「開き直すと分かります」. It offers no press meanwhile (never
// sent twice), says nothing is done until a read shows it, and asks for the press again only when a read shows it did not land.
const AUTO_READS_MS = 25_000
test.describe('a press whose answer never came', () => {
  // The automatic reads take about 15 seconds (`AUTO_WAITS`).
  test.describe.configure({ timeout: 60_000 })
  // Codex review: an approval still running on the server reads as pending at first; that is never taken as "not landed".
  test('approval: still running on the server — an early "pending" read is not final, and it shows done when it settles', async ({ page }) => {
    const state = await openPreview(page, 'approval-card', { offline: '1', recover: 'auto', late: '1' })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await card.getByRole('button', { name: '承認する', exact: true }).click()
    await expect(card).toContainText('承認されました', { timeout: AUTO_READS_MS })
    await expect(card).not.toContainText('もう一度押してください')
    await expect(card.getByRole('button', { name: '承認する', exact: true })).toHaveCount(0)
    await expect(page.locator('#presses')).toHaveText('1')
    expectNoPageErrors(state)
  })

  // Independent review: the unknown press is the request's, not one card's — a second card of it offers no press either.
  test('approval: a second card of the same request offers no press while the first one\'s answer is unknown', async ({ page }) => {
    const state = await openPreview(page, 'approval-card', { offline: '1', twice: '1' })
    const cards = page.getByRole('group', { name: '承認のお願い' })
    await expect(cards).toHaveCount(2)
    await cards.nth(0).getByRole('button', { name: '承認する', exact: true }).click()
    for (const i of [0, 1]) await expect(cards.nth(i).getByRole('button', { name: '承認する', exact: true })).toHaveCount(0)
    await expect(cards.nth(1).getByRole('alert')).toContainText('分かりませんでした')
    expectNoPageErrors(state)
  })

  for (const which of ['approval', 'job'] as const) {
    const cardName = which === 'job' ? '自動の仕事の案' : '承認のお願い'
    const pressName = which === 'job' ? 'これで管理者に出す' : '承認する'
    const query: Record<string, string> = which === 'job' ? { card: 'job' } : {}

    test(`${which}: it had landed — the card reads again, and shows it done only after the read`, async ({ page }) => {
      const state = await openPreview(page, 'approval-card', { ...query, offline: '1', landed: '1' })
      const card = page.getByRole('group', { name: cardName })
      await card.getByRole('button', { name: pressName, exact: true }).click()
      // Unknown: no press offered, no success said.
      await expect(card.getByRole('button', { name: pressName, exact: true })).toHaveCount(0)
      await expect(card.getByRole('alert')).toContainText('分かりませんでした')
      await expect(card.getByRole('alert')).toContainText('［結果を確かめる］', { timeout: AUTO_READS_MS })
      await expect(card).not.toContainText(which === 'job' ? '管理者の確認待ち' : '承認されました')
      await expect(card).not.toContainText('開き直')
      await page.evaluate(() => (window as unknown as { __acbOnline: () => void }).__acbOnline())
      await card.getByRole('button', { name: '結果を確かめる' }).click()
      await expect(card).toContainText(which === 'job' ? '管理者の確認待ち' : '承認されました')
      await expect(card.getByRole('alert')).toHaveCount(0)
      await expect(card.getByRole('button', { name: pressName, exact: true })).toHaveCount(0)
      await expect(page.locator('#presses')).toHaveText('1')
      expectNoPageErrors(state)
    })

    test(`${which}: it had not landed — the read says so, and only the member's next press sends it (once)`, async ({ page }) => {
      const state = await openPreview(page, 'approval-card', { ...query, offline: '1', recover: 'auto' })
      const card = page.getByRole('group', { name: cardName })
      await card.getByRole('button', { name: pressName, exact: true }).click()
      // The connection comes back by itself: one of the automatic reads answers, no ［結果を確かめる］ needed.
      await expect(card.getByRole('alert')).toContainText('もう一度押してください', { timeout: AUTO_READS_MS })
      await expect(card.getByRole('button', { name: '結果を確かめる' })).toHaveCount(0)
      await expect(page.locator('#presses')).toHaveText('0')
      await card.getByRole('button', { name: pressName, exact: true }).click()
      await expect(card).toContainText(which === 'job' ? '管理者の確認待ち' : '承認されました')
      await expect(page.locator('#presses')).toHaveText('1')
      expectNoPageErrors(state)
    })
  }
})

test('the approver sees the change, basis, precedents and materials; 「承認する」 sends the shown hash and the edited reason', async ({ page }) => {
  const state = await openPreview(page, 'approval-card')
  const card = page.getByRole('group', { name: '承認のお願い' })
  const change = card.getByRole('region', { name: '何がどう変わるか' })
  await expect(change).toContainText('1,200,000')
  await expect(change).toContainText('1,500,000')
  // No percentage: beside a rate it reads as the value itself.
  await expect(change).not.toContainText('%')
  // Behind ［くわしく］ (owner 2026-12-25) the basis is one line with the quote's first words (owner decision 2026-11-28).
  await expect(card.getByText('根拠：『チャット窓口も最初から入れたい』（材料 2）')).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(card.getByText('根拠：『チャット窓口も最初から入れたい』（材料 2）')).toBeVisible()
  await expect(card.getByRole('list', { name: '材料' })).toBeHidden()
  await card.getByText('根拠：『チャット窓口も最初から入れたい』（材料 2）').click()
  await expect(card.getByRole('list', { name: '材料' })).toContainText('11/5 商談')
  await card.getByText('前例（同じ部署・同じ欄の承認）：1 件').click()
  await expect(card.getByRole('list', { name: '前例' })).toContainText('対象部署が増えたため')
  await expect(card).toContainText('山田さんの承認待ち')
  const reason = card.getByRole('textbox')
  await expect(reason).toHaveValue('先方が対象を広げたいと言ったため')
  await expect(card).toContainText('AI の下書き。直せます')
  await reason.fill('')
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeDisabled()
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toHaveAccessibleDescription('理由を書くと押せます')
  await reason.fill('対象拡大のため妥当')
  await card.getByRole('button', { name: '承認する', exact: true }).click()
  await expect(page.locator('#sent')).toHaveText(JSON.stringify({ hash: `sha256:${'9c1e'.repeat(16)}`, reason: '対象拡大のため妥当' }))
  await expect(card).toContainText('承認されました。HubSpot の金額も 1,500,000 になりました')
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toHaveCount(0)
  for (const word of ['ハッシュ', 'プラグイン', '型', 'オントロジー', 'sha256']) await expect(card).not.toContainText(word)
  expectNoPageErrors(state)
})

// 承認疲れを減らす (owner 2026-12-23): what the approver must look at is on top — what the rule asking the OK speaks of,
// money with its difference, the state in words — with the rule's own words; a field the rule speaks of that does not
// change shows its value; the other changes fold under one line and open to all of them. Approving sends the same hash.
test('a long value among the other changes is cut where it stands: every name is on the card, the whole text behind ［くわしく］', async ({ page }) => {
  await openPreview(page, 'approval-card', { kind: 'ok', long: '1' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await expect(card.locator('[data-other-changes]')).toHaveText(/^ほかに変わる 3 件：経緯 → .{24}…、次のアクション → 契約書を送る、メモ → 先方の稟議は来週$/)
  await card.getByText('くわしく', { exact: true }).click()
  await expect(card.locator('[aria-label="ほかに変わる項目"]')).toContainText('長い経緯。'.repeat(60))
})

test('an OK for an action: money large, the rule\'s field and the state under it with the rule\'s words; the rest named in sight, their values before one press away', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'ok' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  const top = card.locator('[aria-label="変える項目"] [data-fact]')
  const main = card.locator('[data-key-value]')
  await expect(main).toHaveCount(1)
  await expect(main).toContainText('1,350,000円')
  await expect(main).toContainText('−150,000円')
  await expect(top).toHaveCount(2)
  await expect(top.nth(0)).toHaveText(/割引.*10.*18$/)
  await expect(top.nth(1)).toContainText('進めている')
  await expect(top.nth(1)).toContainText('受注')
  const size = (text: string) => card.getByText(text, { exact: true }).evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  expect(await size('1,350,000円')).toBeGreaterThan(await size('受注'))
  await expect(card).not.toContainText('open')
  await expect(card.getByRole('note')).toHaveText('割引が 15% を超えるので、営業の責任者の OK が要ります')
  // The other changes are named in sight with what they become; from which value is one press away.
  await expect(card.locator('[data-other-changes]')).toHaveText('ほかに変わる 2 件：次のアクション → 契約書を送る、メモ → 先方の稟議は来週')
  const rest = card.locator('[aria-label="ほかに変わる項目"]')
  await expect(rest).toBeHidden()
  // What the rule speaks of and this leaves as it is stands in sight: the approver decides on it.
  await expect(card.locator('[aria-label="変わらない項目"]')).toHaveText('区分大企業（変わりません）')
  await expect(card.locator('[aria-label="変わらない項目"]')).toBeVisible()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(rest.locator('[data-fact]')).toHaveCount(2)
  await expect(rest).toContainText('見積を送る')
  await expect(rest).toContainText('契約書を送る')
  await expect(rest).toContainText('先方の稟議は来週')
  await card.getByRole('button', { name: '承認する', exact: true }).click()
  await expect(page.locator('#sent')).toHaveText(JSON.stringify({ hash: `sha256:${'9c1e'.repeat(16)}`, reason: '先方が対象を広げたいと言ったため' }))
  expectNoPageErrors(state)
})

test('an OK whose rule was written otherwise since: no reason is told, it cannot be approved, and the card says so', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'ok', ruleChanged: '1' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await expect(card).not.toContainText('OK が要ります')
  await expect(card.getByRole('note')).toContainText('お願いの後で決まりが書き換わりました')
  // The server would refuse it: the button cannot be pressed, and sending back stays.
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeDisabled()
  await expect(card.getByRole('button', { name: '差し戻す', exact: true })).toBeEnabled()
  expectNoPageErrors(state)
})

test('a request whose record the viewer does not read now says so instead of an empty card, never 「根拠：なし」', async ({ page }) => {
  for (const [viewer, words] of [['approver', '差し戻しはできます。'], ['requester', '取り下げはできます。']]) {
    const state = await openPreview(page, 'approval-card', { kind: 'hidden', viewer })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await expect(card.getByRole('note')).toHaveText(`対象の記録を今は読めないため、中身を出していません。${words}`)
    await expect(card).not.toContainText('根拠：なし')
    // Nothing to open to: no ［くわしく］ that opens to nothing.
    await expect(card.getByText('くわしく', { exact: true })).toHaveCount(0)
    expectNoPageErrors(state)
  }
})

test('a request whose reason is left out says whom to ask, never 「根拠：なし」, and can be approved at once', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'no-reason' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await expect(card.getByText('理由は、頼んだ人に聞いてください。', { exact: true })).toBeVisible()
  await expect(card.getByRole('region', { name: '何がどう変わるか' })).toContainText('新しく作る')
  await expect(card.getByRole('textbox')).toHaveValue('内容を確かめて押しました')
  await expect(card).not.toContainText('根拠：なし')
  // Nobody makes up a reason to approve; sending back still says why.
  await expect(card.getByRole('button', { name: '差し戻す', exact: true })).toBeDisabled()
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeEnabled()
  await card.getByRole('textbox').fill('金額をもう一度確かめてください')
  await expect(card.getByRole('button', { name: '差し戻す', exact: true })).toBeEnabled()
  expectNoPageErrors(state)
})

// What the person saw is what is approved: the card sends the hash of the content it draws. When the server's content
// changed meanwhile it refuses (CONTENT_CHANGED), the card shows the new content, and only a press on that sends its hash.
test('content that changed after the card was drawn is shown again before it can be approved; each approve sends the hash of what was on screen', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { change: '1', direct: '1' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  const change = card.getByRole('region', { name: '何がどう変わるか' })
  const approve = card.getByRole('button', { name: '承認する', exact: true })
  await expect(change).toContainText('1,500,000')
  await page.evaluate(() => (window as unknown as { __acbChangeContent: () => void }).__acbChangeContent())
  await approve.click()
  await expect(card.getByRole('alert')).toContainText('内容が変わりました。もう一度確かめてください')
  await expect(change).toContainText('1,800,000')
  await expect(change).not.toContainText('1,500,000')
  await expect(page.locator('#done')).toHaveText('0')
  await approve.click()
  await expect(card).toContainText('承認されました')
  await expect(page.locator('#hashes')).toHaveText(`sha256:${'9c1e'.repeat(16)},sha256:${'7d2a'.repeat(16)}`)
  // Where the card is worked through a list (the inbox), only the finished press moves it on.
  await expect(page.locator('#done')).toHaveText('1')
  expectNoPageErrors(state)
})

test('the buttons stay at the bottom of a short screen while a long card is on it', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 420 })
  const state = await openPreview(page, 'approval-card', { kind: 'create' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await card.getByRole('region', { name: '何がどう変わるか' }).scrollIntoViewIfNeeded()
  const bar = card.locator('[data-card-actions]')
  await expect(bar.getByRole('button', { name: '承認する', exact: true })).toBeInViewport()
  const cardBox = (await card.boundingBox())!
  const barBox = (await bar.boundingBox())!
  // The card runs past the screen's bottom; the bar is drawn at the screen's bottom, not the card's.
  expect(cardBox.y + cardBox.height).toBeGreaterThan(420)
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(421)
  expectNoPageErrors(state)
})

test('［大きく開く（タブ）］ opens the same request as a tab, and is not offered where nothing opens one', async ({ page }) => {
  let state = await openPreview(page, 'approval-card', { openLarge: '1' })
  let card = page.getByRole('group', { name: '承認のお願い' })
  await card.getByRole('button', { name: '大きく開く（タブ）' }).click()
  await expect(page.locator('#opened')).toHaveText('approval-preview0001')
  expectNoPageErrors(state)
  state = await openPreview(page, 'approval-card')
  card = page.getByRole('group', { name: '承認のお願い' })
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeVisible()
  await expect(card.getByRole('button', { name: '大きく開く（タブ）' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the requester (not the approver) has no approve or send-back button, only 取り下げる', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { viewer: 'requester' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await expect(card).toContainText('山田さんの承認待ち')
  await expect(card.getByRole('button', { name: '承認する' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '差し戻す' })).toHaveCount(0)
  // Their AI's draft is shown as what it is, not as a reason box.
  await expect(card).toContainText('AI のまとめ（参考）：先方が対象を広げたいと言ったため')
  await expect(card.getByRole('textbox')).toHaveCount(0)
  await expect(card.getByRole('button', { name: '取り下げる' })).toBeVisible()
  expectNoPageErrors(state)
})

test('a new deal with similar ones: the approver first says whether it is the same; 「同じ」 makes nothing and links the meeting', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'create' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  const similar = card.getByRole('list', { name: '似ているもの' })
  await expect(similar).toContainText('研修導入（検証A社）')
  await expect(similar).toContainText('提案・担当 佐藤さん・更新 2026年10月30日・同じ相手')
  await expect(similar).toContainText('名前が似ています')
  // Always under the list: what the approver cannot read is left out.
  await expect(card.getByText('あなたが見られない記録は、ここには出ません。')).toBeVisible()
  await card.getByRole('textbox').fill('新しい研修の相談のため')
  // Not before choosing: approving a possible duplicate is one click away from a second deal.
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeDisabled()
  await expect(card).toContainText('先に「同じかどうか」を選ぶと承認できます')
  await card.getByRole('button', { name: '別の案件として作る' }).click()
  await expect(card.getByRole('button', { name: '承認する', exact: true })).toBeEnabled()
  await expect(card.getByRole('button', { name: 'これと同じ案件です（作らない）' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('「別の案件として作る」 holds only for the content it was chosen on: new content asks again', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'create', change: '1' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  const approve = card.getByRole('button', { name: '承認する', exact: true })
  await card.getByRole('button', { name: '別の案件として作る' }).click()
  await page.evaluate(() => (window as unknown as { __acbChangeContent: () => void }).__acbChangeContent())
  await approve.click()
  await expect(card.getByRole('alert')).toContainText('内容が変わりました')
  await expect(approve).toBeDisabled()
  await expect(card.getByRole('button', { name: 'これと同じ案件です（作らない）' }).first()).toBeVisible()
  expectNoPageErrors(state)
})

test('「これと同じ案件です（作らない）」 sends that record and, by default, the meeting link', async ({ page }) => {
  const state = await openPreview(page, 'approval-card', { kind: 'create' })
  const card = page.getByRole('group', { name: '承認のお願い' })
  await card.getByRole('button', { name: 'これと同じ案件です（作らない）' }).first().click()
  await expect(page.locator('#sent')).toHaveText(JSON.stringify({ recordId: 'deal-preview02', linkMeeting: true }))
  await expect(card).toContainText('作りませんでした。会議もこの記録につなぎました。')
  await expect(card).toContainText('取り下げられました')
  await expect(card.getByRole('button', { name: '承認する' })).toHaveCount(0)
  expectNoPageErrors(state)
})

// 「管理する人に頼む」 (approvals.md "Skills asked to be shared"): the card shows what would be shared — every file in full —,
// 「承認して置く」 hands main the hash of exactly that (main computes it again from the files before writing), 「断る」's
// reason is what the requester reads, and ［もう一度置く］ is the server's word (approved, not placed), whenever the card opens.
test.describe('a Skill asked to be shared', () => {
  test('shows every file in full; 「承認して置く」 sends the shown hash and the reason with the company folder', async ({ page }) => {
    const state = await openPreview(page, 'approval-card', { kind: 'skill' })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await expect(card).toContainText('Skill をみんなで使うお願い：visit-report')
    await expect(card).toContainText('営業部 に Skill「visit-report」を置き')
    // SKILL.md first and open, to its last line however long; every other file's text one click away.
    const skillMd = card.locator('[data-skill-file="SKILL.md"]')
    await expect(skillMd.locator('pre')).toContainText('1. 会った人と話したことを聞く')
    await expect(skillMd.locator('pre')).toContainText('最後の行：報告は templates/report.md の形で。')
    const template = card.locator('[data-skill-file="templates/report.md"]')
    await expect(template.locator('pre')).toBeHidden()
    await template.locator('summary').click()
    await expect(template.locator('pre')).toContainText('- 次にすること：')
    await expect(card.getByRole('button', { name: '承認する', exact: true })).toHaveCount(0)
    await card.getByRole('textbox').fill('中身を確かめました')
    await card.getByRole('button', { name: '承認して置く' }).click()
    await expect(card).toContainText('置きました。次の同期で、みんなに届きます。')
    expect(JSON.parse(await page.locator('#sent').textContent() ?? '{}')).toEqual({ rootPath: '/Users/preview/見本商事', hash: `sha256:${'9c1e'.repeat(16)}`, reason: '中身を確かめました' })
    expectNoPageErrors(state)
  })

  test('「断る」 sends the reason the requester reads; a placement that failed after approving offers ［もう一度置く］', async ({ page }) => {
    const state = await openPreview(page, 'approval-card', { kind: 'skill' })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await card.getByRole('textbox').fill('個人の名前が入っています')
    await card.getByRole('button', { name: '断る' }).click()
    await expect(card).toContainText('断られました：個人の名前が入っています')
    expect(JSON.parse(await page.locator('#sent').textContent() ?? '{}')).toEqual({ sendBack: '個人の名前が入っています' })
    expectNoPageErrors(state)

    const failing = await openPreview(page, 'approval-card', { kind: 'skill', place: 'fail' })
    const again = page.getByRole('group', { name: '承認のお願い' })
    await again.getByRole('textbox').fill('ok')
    await again.getByRole('button', { name: '承認して置く' }).click()
    await expect(again.getByRole('alert')).toContainText('置けませんでした')
    await expect(again.getByRole('button', { name: 'もう一度置く' })).toBeVisible()
    expectNoPageErrors(failing)
  })

  test('approved and not placed: ［もう一度置く］ is there when the card is opened again, gone once placed', async ({ page }) => {
    const state = await openPreview(page, 'approval-card', { kind: 'skill', opened: 'unplaced' })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await expect(card).toContainText('まだ置いていません')
    await card.getByRole('button', { name: 'もう一度置く' }).click()
    await expect(card).toContainText('置きました。次の同期で、みんなに届きます。')
    await expect(card).toContainText('承認して置きました')
    await expect(card.getByRole('button', { name: 'もう一度置く' })).toHaveCount(0)
    expectNoPageErrors(state)
  })
})

// A new record prepared from a meeting (owner decision 2026-12-24): what it is joined to, and who will read the meeting, is said
// before the press; the press sends back what was drawn; after it the card says how the meeting stands.
test.describe('a create prepared from a meeting', () => {
  const open = async (page: Page, join: string, extra: Record<string, string> = {}) => {
    const state = await openPreview(page, 'approval-card', { kind: 'create', join, ...extra })
    const card = page.getByRole('group', { name: '承認のお願い' })
    await card.getByRole('button', { name: /別の案件として作る/ }).click()
    return { state, joined: card.getByRole('region', { name: 'つながるもの' }), press: card.getByRole('button', { name: '承認する', exact: true }) }
  }
  test('the 相手, the meeting and who will read it before the press; the press carries the digest; then 「つながっています」', async ({ page }) => {
    const { state, joined, press } = await open(page, 'link')
    await expect(joined).toContainText('取引先：検証A社')
    await expect(joined).toContainText('会議：11/5 商談')
    await expect(joined).toContainText('営業部のみんなに見えます')
    await press.click()
    await expect(page.locator('#sent')).toContainText(`"join":"sha256:${'7'.repeat(64)}"`)
    await expect(joined).toHaveText('会議も、作った案件につながっています。')
    expectNoPageErrors(state)
  })
  test('not the approver\'s to choose: said before the press, with nobody promised to read it', async ({ page }) => {
    const { joined, press } = await open(page, 'not-yours')
    await expect(joined).toContainText('会議はつなぎません。あとで会議の担当の人が選びます。')
    await expect(joined).not.toContainText('見えます')
    await press.click()
    await expect(joined).toHaveText('会議はまだつながっていません。会議の担当の人が選びます。')
  })
  test('the meeting could not be linked: the card says so and leads to the meeting', async ({ page }) => {
    const { joined, press } = await open(page, 'fails', { openLarge: '1' })
    await press.click()
    await expect(joined).toContainText('会議はまだ、作った案件につながっていません。')
    await joined.getByRole('button', { name: '会議を開いて選ぶ' }).click()
    await expect(page.locator('#opened')).toHaveText('meeting-preview01')
  })
})
