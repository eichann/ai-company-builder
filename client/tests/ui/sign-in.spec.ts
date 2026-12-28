// The screens before sign-in (tests/sign-in-ui.tsx), UX review 20: the app waits for the
// invitation's 「アプリを開く」, an offered address is shown on the sign-in form and ［ログイン］
// connects to it — only to the address on screen — then signs in. Main's own guards are
// app-link.test.ts; this pins what the member sees and what the screen sends.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

type Control = { calls: unknown[][]; offer: (server: string | null) => void }
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __acbSignIn: Control }).__acbSignIn.calls)
const callsOf = async (page: Page, name: string) => (await calls(page)).filter(call => call[0] === name)
const signInWith = async (page: Page) => {
  await page.getByLabel('メールアドレス').fill('yamada@example.com')
  await page.getByLabel('パスワード').fill('secret-pw')
  await page.getByRole('button', { name: 'ログイン' }).click()
}

test('with no server, the first screen waits for the invitation; typing the address is the side path', async ({ page }) => {
  const state = await openPreview(page, 'sign-in', { screen: 'server' })
  await expect(page.getByRole('heading', { name: 'AI Company Builder へようこそ' })).toBeVisible()
  await expect(page.getByText('メールのページで［アプリを開く］を押します')).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('招待のリンクを待っています')
  await expect(page.getByRole('textbox')).toHaveCount(0)
  await page.getByRole('button', { name: '招待のメールが見当たらないとき' }).click()
  await page.getByLabel('会社のアドレス').fill('acb.example.com/')
  await page.getByRole('button', { name: '次へ' }).click()
  await expect.poll(() => callsOf(page, 'complete')).toHaveLength(1)
  expect(await callsOf(page, 'validateServerUrl')).toEqual([['validateServerUrl', 'https://acb.example.com']])
  expect(await callsOf(page, 'setServerUrl')).toEqual([['setServerUrl', 'https://acb.example.com']])
  expectNoPageErrors(state)
})

test('a link clicked while the app waits shows its host on the sign-in form; nothing is sent before ログイン', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'server' })
  await page.evaluate(() => (window as unknown as { __acbSignIn: Control }).__acbSignIn.offer('https://midori.example.com'))
  await expect(page.getByRole('heading', { name: 'ログインして参加' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('midori.example.com')
  expect(await callsOf(page, 'acceptAppLinkServer')).toEqual([])
  expect(await callsOf(page, 'signIn')).toEqual([])
})

test('ログイン on an offered address connects to the address on screen first, then signs in', async ({ page }) => {
  const state = await openPreview(page, 'sign-in', { screen: 'offer', accept: 'ok', signin: 'ok' })
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('acb.example.com')
  await signInWith(page)
  await expect.poll(() => callsOf(page, 'complete')).toHaveLength(1)
  const order = (await calls(page)).map(call => call[0]).filter(name => name === 'acceptAppLinkServer' || name === 'signIn')
  expect(order).toEqual(['acceptAppLinkServer', 'signIn'])
  expect(await callsOf(page, 'acceptAppLinkServer')).toEqual([['acceptAppLinkServer', 'https://acb.example.com']])
  expectNoPageErrors(state)
})

test('an address that cannot be connected to sends no password', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'offer' })
  await signInWith(page)
  await expect(page.getByRole('alert')).toHaveText('つなげませんでした。')
  expect(await callsOf(page, 'signIn')).toEqual([])
})

test('a newer link replacing the address after the screen showed it: the old address is refused and no password is sent', async ({ page }) => {
  // The clock stands still from here on, so the screen's own look (every 1.5 s) never comes between the link's change and
  // the press. Paused well ahead: the clock runs while the page loads, and it cannot be paused at a moment already past.
  await page.clock.install({ time: new Date('2026-11-29T09:00:00+09:00') })
  await openPreview(page, 'sign-in', { screen: 'offer', accept: 'ok', signin: 'ok' })
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('acb.example.com')
  await page.clock.pauseAt(new Date('2026-11-29T10:00:00+09:00'))
  await page.evaluate(() => (window as unknown as { __acbSignIn: Control }).__acbSignIn.offer('https://other.example.com'))
  await signInWith(page)
  await expect(page.getByRole('alert')).toHaveText('招待のリンクが新しくなりました。')
  expect(await callsOf(page, 'acceptAppLinkServer')).toEqual([['acceptAppLinkServer', 'https://acb.example.com']])
  expect(await callsOf(page, 'signIn')).toEqual([])
})

test('an address typed before a link came, whose check ends after ログイン on the link: not saved, the password goes only to the address on screen', async ({ page }) => {
  const state = await openPreview(page, 'sign-in', { screen: 'server', accept: 'ok', validate: 'hold' })
  await page.getByRole('button', { name: '招待のメールが見当たらないとき' }).click()
  await page.getByLabel('会社のアドレス').fill('typed.example.com')
  await page.getByRole('button', { name: '次へ' }).click()
  await expect.poll(() => callsOf(page, 'validateServerUrl')).toHaveLength(1)
  // The invitation's link arrives while the typed address is still being checked.
  await page.evaluate(() => (window as unknown as { __acbSignIn: Control }).__acbSignIn.offer('https://invited.example.com'))
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('invited.example.com')
  await signInWith(page)
  await expect(page.getByRole('alert')).toHaveText('メールアドレスかパスワードが違います')
  // Now the typed address's check answers: what started on the screen that is gone is not applied.
  await page.evaluate(() => (window as unknown as { __acbSignIn: Control & { release: () => void } }).__acbSignIn.release())
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)))
  await page.getByRole('button', { name: 'ログイン' }).click()
  await expect.poll(() => callsOf(page, 'signIn')).toHaveLength(2)
  expect(await callsOf(page, 'setServerUrl')).toEqual([])
  // Each sign-in names the address on screen, so main can refuse when it is not the saved one.
  expect((await callsOf(page, 'signIn')).map(call => call[2])).toEqual(['https://invited.example.com', 'https://invited.example.com'])
  expect(await callsOf(page, 'passwordSentTo')).toEqual([['passwordSentTo', 'https://invited.example.com'], ['passwordSentTo', 'https://invited.example.com']])
  expect(await callsOf(page, 'complete')).toEqual([])
  expectNoPageErrors(state)
})

test('a wrong password after connecting stays on the same address and retries only the sign-in', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'offer', accept: 'ok' })
  await signInWith(page)
  await expect(page.getByRole('alert')).toHaveText('メールアドレスかパスワードが違います')
  // Connected: つながない is gone, the address stays.
  await expect(page.getByRole('button', { name: 'つながない' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('acb.example.com')
  await page.getByRole('button', { name: 'ログイン' }).click()
  await expect.poll(() => callsOf(page, 'signIn')).toHaveLength(2)
  expect(await callsOf(page, 'acceptAppLinkServer')).toHaveLength(1)
})

test('つながない forgets the offered address and goes back to waiting', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'offer' })
  await page.getByRole('button', { name: 'つながない' }).click()
  await expect(page.getByRole('heading', { name: 'AI Company Builder へようこそ' })).toBeVisible()
  expect(await callsOf(page, 'dismissAppLinkServer')).toHaveLength(1)
  expect(await callsOf(page, 'acceptAppLinkServer')).toEqual([])
})

test('the login screen of a configured app shows where the password goes', async ({ page }) => {
  await openPreview(page, 'sign-in')
  await expect(page.getByRole('heading', { name: 'ログイン' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('acb.example.com')
  await expect(page.getByRole('button', { name: 'つながない' })).toHaveCount(0)
  await signInWith(page)
  await expect.poll(() => callsOf(page, 'signIn')).toEqual([['signIn', 'yamada@example.com', 'https://acb.example.com']])
})

test('a newer link while the member types: the new address is said, and what was typed for the old one is cleared', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'offer', accept: 'ok', signin: 'ok' })
  await page.getByLabel('メールアドレス').fill('yamada@example.com')
  await page.getByLabel('パスワード').fill('secret-pw')
  await page.evaluate(() => (window as unknown as { __acbSignIn: Control }).__acbSignIn.offer('https://other.example.com'))
  await expect(page.getByRole('region', { name: 'つなぎ先' })).toContainText('other.example.com')
  await expect(page.getByText(/つなぎ先が変わりました。/)).toBeVisible()
  await expect(page.getByLabel('パスワード')).toHaveValue('')
  expect(await callsOf(page, 'acceptAppLinkServer')).toEqual([])
})

test('the whole app: a sign-in that fails leaves the form as typed and says why', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'app' })
  await signInWith(page)
  await expect(page.getByRole('alert')).toHaveText('メールアドレスかパスワードが違います')
  await expect(page.getByLabel('メールアドレス')).toHaveValue('yamada@example.com')
})

test('the address last signed in with is there next time, the cursor at the password; emptied, it is gone', async ({ page }) => {
  await openPreview(page, 'sign-in')
  await signInWith(page)
  await expect(page.getByRole('alert')).toBeVisible()
  // A sign-in that failed keeps nothing.
  await openPreview(page, 'sign-in', { signin: 'ok' })
  await expect(page.getByLabel('メールアドレス')).toHaveValue('')
  await signInWith(page)
  await expect.poll(() => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('lastSignInEmail:'))))
    .toEqual([['lastSignInEmail:https://acb.example.com', 'yamada@example.com']])
  await openPreview(page, 'sign-in')
  await expect(page.getByLabel('メールアドレス')).toHaveValue('yamada@example.com')
  await expect(page.getByLabel('パスワード')).toBeFocused()
  await page.getByLabel('メールアドレス').fill('')
  await openPreview(page, 'sign-in')
  await expect(page.getByLabel('メールアドレス')).toHaveValue('')
  await expect(page.getByLabel('メールアドレス')).toBeFocused()
})

const endSignIn = (page: Page) => page.evaluate(() => (window as unknown as { __acbSignIn: { end: () => void } }).__acbSignIn.end())
const banner = (page: Page) => page.getByTestId('sign-in-ended-banner')

test('ログインが切れました: said over the screen, and the same person goes on with it as it is', async ({ page }) => {
  const state = await openPreview(page, 'sign-in', { screen: 'app', signedin: '1', signin: 'ok' })
  await expect(page.getByText('yamada@example.com')).toBeVisible()
  await expect(banner(page)).toHaveCount(0)
  // The very screen that is open, not one drawn again: a mark on it is still there at the end.
  const onScreen = page.getByText('yamada@example.com').first()
  await onScreen.evaluate(el => el.setAttribute('data-same-screen', '1'))
  await endSignIn(page)
  await expect(banner(page)).toContainText('ログインが切れました')
  await banner(page).getByRole('button', { name: 'ログインし直す' }).click()
  // Whose screen it is cannot be changed here: only the password is asked.
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(1)
  await page.getByLabel('パスワード').fill('secret-pw')
  await page.getByRole('dialog').getByRole('button', { name: 'ログイン', exact: true }).click()
  await expect(banner(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await callsOf(page, 'signInAgain')).toEqual([['signInAgain', 'yamada@example.com', 'https://acb.example.com']])
  await expect(page.locator('[data-same-screen]')).toHaveCount(1)
  expect([await callsOf(page, 'saveTabs'), await callsOf(page, 'signOut')]).toEqual([[], []])
  expectNoPageErrors(state)
})

test('ログインし直す that fails says why and stays; the banner too', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'app', signedin: '1' })
  await endSignIn(page)
  await banner(page).getByRole('button', { name: 'ログインし直す' }).click()
  await page.getByLabel('パスワード').fill('wrong')
  await page.getByRole('dialog').getByRole('button', { name: 'ログイン', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('メールアドレスかパスワードが違います')
  await page.getByRole('dialog').getByRole('button', { name: 'やめる' }).click()
  await expect(banner(page)).toHaveCount(1)
})

test('別の人でログインする: the tabs are saved, then the screen closes; nothing of the person before is left on it', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'app', signedin: '1', signin: 'ok' })
  await endSignIn(page)
  await banner(page).getByRole('button', { name: 'ログインし直す' }).click()
  await page.getByRole('button', { name: '別の人でログインする' }).click()
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible()
  expect((await calls(page)).map(c => c[0]).filter(n => n === 'saveTabs' || n === 'signOut')).toEqual(['saveTabs', 'signOut'])
  await expect(page.getByText('山田 太郎')).toHaveCount(0)
  await expect(banner(page)).toHaveCount(0)
  await expect(page.getByLabel('メールアドレス')).toHaveValue('')
})

test('the AI settings say that Git for Windows is missing, only with Claude Code there to use it', async ({ page }) => {
  const line = page.getByText('この PC に Git for Windows が入っていないため')
  await openPreview(page, 'sign-in', { screen: 'chat-settings', git: 'missing' })
  await expect(line).toBeVisible()
  if (process.env.ACB_SHOT) await page.screenshot({ path: process.env.ACB_SHOT })
  const others: Record<string, string>[] = [{}, { git: 'missing', claude: 'missing' }, { git: 'missing', mode: 'codex' }]
  for (const other of others) {
    await openPreview(page, 'sign-in', { screen: 'chat-settings', ...other })
    await expect(page.getByRole('button', { name: '保存' })).toBeVisible()
    await expect(line).toHaveCount(0)
  }
})

test('the AI settings offer one model for the helper AIs, saved only when the member changes it', async ({ page }) => {
  await openPreview(page, 'sign-in', { screen: 'chat-settings' })
  const field = page.getByLabel('裏で働くAIのモデル')
  await expect(field).toHaveValue('sonnet-5-6')
  await expect(page.getByText('ブラウザの操作や調べものなど、裏で手伝う AI に使います。使えないアカウントでは、別のモデルに切り替えます。')).toBeVisible()
  const saved = async () => (await calls(page)).filter(c => c[0] === 'setHelperModel')
  await page.getByRole('button', { name: '保存' }).click()
  await expect(page.getByRole('button', { name: '保存' })).toBeEnabled()
  expect(await saved()).toEqual([])
  await field.selectOption({ label: 'Opus 5.5' })
  await page.getByRole('button', { name: '保存' }).click()
  await expect.poll(saved).toEqual([['setHelperModel', 'opus-5-5']])
  await field.selectOption({ label: 'Opus 5.6' })
  await page.getByRole('button', { name: '保存' }).click()
  await expect.poll(saved).toEqual([['setHelperModel', 'opus-5-5'], ['setHelperModel', 'opus-5-6']])
  // An agent with no such choice has no field.
  await openPreview(page, 'sign-in', { screen: 'chat-settings', mode: 'codex' })
  await expect(page.getByRole('button', { name: '保存' })).toBeVisible()
  await expect(field).toHaveCount(0)
})
