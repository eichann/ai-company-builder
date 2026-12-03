// 「商談のあと」 on screen (milestone 4 G9, .claude/rules/minutes.md "The app"): the
// task list's 「AI の番」 row above the real ChatPanel (tests/chat-header-ui.tsx ?minutes=1). The
// checker, the first message's wording and the card's data are pinned in
// tests/minutes-app.test.ts; this pins how the pieces are wired together.
import { test, expect, type Page } from '@playwright/test'
import { openPreview } from './helpers'

type Control = {
  requests: Array<{ path: string; body: Record<string, unknown> | null }>
  open(): boolean
  send(chunk: unknown): void
  finish(): void
  minutesLinks: Array<[string, string, string]>
}
const chat = async <T>(page: Page, fn: (control: Control) => T) =>
  (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate(fn)

const MINUTES_ID = 'minutes-0a1b2c3d4e5f60718293a4b5'
const day = () => { const d = new Date('2026-11-05T06:00:00.000Z'); return `${d.getMonth() + 1}/${d.getDate()}` }

test('「読み取る」 starts a consultation 「<件名> のあと」 linked to the minutes, and the deal choice links the chosen deal', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', minutes: '1' })
  const notices = page.getByRole('region', { name: 'AI の番' })
  await expect(notices).toContainText('A社 商談')
  await expect(page.locator('.cm-content[role="textbox"]').locator('visible=true')).toBeVisible()

  await notices.getByRole('button', { name: '自分で読み取る' }).click()
  await expect.poll(() => chat(page, c => c.requests.filter(r => r.path === '/api/chat').length)).toBe(1)
  // The member's first message names the minutes by id; the conversation is stored with it and its title.
  const saved = await chat(page, c => c.requests.find(r => r.path === 'flushChatSession')?.body)
  expect(saved?.minutesId).toBe(MINUTES_ID)
  expect(saved?.title).toBe(`A社 商談 のあと（${day()}）`)
  expect(JSON.stringify(saved?.messages)).toContain(`minutes_read で会議 ${MINUTES_ID} の議事録`)
  await expect(page.getByText(`A社 商談 のあと（${day()}）`).first()).toBeVisible()

  // The minutes tool found two candidate まとまり (deals): the app's card, in the reply.
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await chat(page, c => c.send({ type: 'data-minutes-deal-choice', id: 'minutes-deal-card-1', data: {
    id: 'card-1', companyId: 'preview-company', minutesId: 'minutes-0a1b2c3d4e5f60718293a4b5', meetingTitle: 'A社 商談',
    candidates: [{ id: 'deal-aaaaaa01', title: '研修導入', typeLabel: '案件' }, { id: 'deal-bbbbbb02', title: '追加導入', typeLabel: '案件' }],
  } }))
  // Asked in the candidates' kind (案件), never 「まとまり」.
  const card = page.getByRole('group', { name: 'どの案件の会議ですか？' })
  await expect(card).toBeVisible()
  await card.getByRole('radio', { name: '追加導入' }).check()
  await card.getByRole('button', { name: 'これにする' }).click()
  await expect(card.getByRole('status')).toContainText('「追加導入」につなぎました')
  expect(await chat(page, c => c.minutesLinks)).toEqual([['preview-company', MINUTES_ID, 'deal-bbbbbb02']])
  await chat(page, c => c.finish())
})

test('no candidate: the card offers the member\'s open 案件・プロジェクト (their own first, a few) and links the one chosen; none read → tell the AI', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', minutes: '1' })
  await page.getByRole('region', { name: 'AI の番' }).getByRole('button', { name: '自分で読み取る' }).click()
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await chat(page, c => c.send({ type: 'data-minutes-deal-choice', id: 'minutes-deal-card-0', data: {
    id: 'card-0', companyId: 'preview-company', minutesId: 'minutes-0a1b2c3d4e5f60718293a4b5', meetingTitle: 'A社 商談', candidates: [],
  } }))
  const card = page.getByRole('group', { name: 'どの案件・プロジェクトの会議ですか？' })
  await expect(card).toContainText('候補が見つかりませんでした。下から選ぶか、案件・プロジェクトの名前を AI に伝えてください。')
  // The member's own first, at most 8, and a line that more exist; linking shows part of the meeting to its readers.
  const radios = card.getByRole('radio')
  await expect(radios).toHaveCount(8)
  await expect(radios.first()).toHaveAccessibleName(/^プロジェクト9 /)
  await expect(card).toContainText('ほかにもあります')
  await expect(card).toContainText('この会議の内容の一部')
  await expect(card.getByRole('button', { name: '案件・プロジェクトはない（社内の会議など）' })).toBeVisible()
  await card.getByRole('radio', { name: 'プロジェクト2' }).check()
  await card.getByRole('button', { name: 'これにする' }).click()
  await expect(card.getByRole('status')).toContainText('「プロジェクト2」につなぎました')
  expect(await chat(page, c => c.minutesLinks)).toEqual([['preview-company', MINUTES_ID, 'project-000001']])
  await chat(page, c => c.finish())
})

test('no candidate and the list cannot be read: the card says to tell the AI and still offers 「ない」', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', minutes: '1', bundles: 'fail' })
  await page.getByRole('region', { name: 'AI の番' }).getByRole('button', { name: '自分で読み取る' }).click()
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await chat(page, c => c.send({ type: 'data-minutes-deal-choice', id: 'minutes-deal-card-0', data: {
    id: 'card-0', companyId: 'preview-company', minutesId: 'minutes-0a1b2c3d4e5f60718293a4b5', meetingTitle: 'A社 商談', candidates: [],
  } }))
  const card = page.getByRole('group', { name: 'どの案件・プロジェクトの会議ですか？' })
  await expect(card).toContainText('名前を AI に伝えてください（案件・プロジェクトの一覧は読み込めませんでした）')
  await expect(card.getByRole('radio')).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'これにする' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '案件・プロジェクトはない（社内の会議など）' })).toBeVisible()
  await chat(page, c => c.finish())
})

test('a proposal 「『〇〇』の会議ですか？」: ［つなぐ］ is the member\'s own link (only while none is linked), ［つながない］ sends nothing, a refusal is said', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', minutes: '1' })
  await page.getByRole('region', { name: 'AI の番' }).getByRole('button', { name: '自分で読み取る' }).click()
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  const proposal = async (id: string, bundle: { id: string; title: string; typeLabel: string }) => {
    const chunk = {
      type: 'data-minutes-deal-choice', id: `minutes-deal-${id}`,
      data: { id, companyId: 'preview-company', minutesId: 'minutes-0a1b2c3d4e5f60718293a4b5', meetingTitle: 'A社 商談', candidates: [bundle], proposed: bundle },
    }
    await (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate((c, part) => c.send(part), chunk)
  }
  await proposal('p-1', { id: 'deal-aaaaaa01', title: '研修導入', typeLabel: '案件' })
  const card = page.getByRole('group', { name: '『研修導入』の会議ですか？' })
  // The meeting, the まとまり and what linking shows, before any press; no list, no 「ない」.
  await expect(card).toContainText('会議「A社 商談」を、案件「研修導入」につなぐ案です')
  await expect(card).toContainText('この会議の内容の一部')
  await expect(card.getByRole('radio')).toHaveCount(0)
  await card.getByRole('button', { name: 'つなぐ' }).click()
  await expect(card.getByRole('status')).toContainText('「研修導入」につなぎました')
  expect(await chat(page, c => c.minutesLinks)).toEqual([['preview-company', MINUTES_ID, 'deal-aaaaaa01']])

  await proposal('p-2', { id: 'deal-bbbbbb02', title: '追加導入', typeLabel: '案件' })
  const declined = page.getByRole('group', { name: '『追加導入』の会議ですか？' })
  await declined.getByRole('button', { name: 'つながない' }).click()
  await expect(declined.getByRole('status')).toContainText('つなぎませんでした')
  expect(await chat(page, c => c.minutesLinks)).toHaveLength(1)

  await proposal('p-3', { id: 'deal-taken01', title: '別件', typeLabel: '案件' })
  const taken = page.getByRole('group', { name: '『別件』の会議ですか？' })
  await taken.getByRole('button', { name: 'つなぐ' }).click()
  await expect(taken.getByRole('alert')).toContainText('もう案件・プロジェクトにつながっているか')
  await expect(taken.getByRole('button', { name: 'つなぐ' })).toBeVisible()
  expect(await chat(page, c => c.minutesLinks)).toHaveLength(1)
  await chat(page, c => c.finish())
})

test('with Codex, 「読み取る」 says it is done in a Claude Code consultation and starts nothing', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual', minutes: '1', agent: 'codex' })
  await expect(page.locator('.cm-content[role="textbox"]').locator('visible=true')).toBeVisible()
  await page.getByRole('region', { name: 'AI の番' }).getByRole('button', { name: '自分で読み取る' }).click()
  await expect(page.getByRole('alert')).toContainText('議事録の読み取りは Claude Code の相談でできます')
  await page.waitForTimeout(300)
  expect(await chat(page, c => c.requests.filter(r => r.path === '/api/chat').length)).toBe(0)
})
