/** The delivery sample's screen, on the sample's work and on an unlike one made from it by its words alone. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, strayEmptyValues, test as base, watch, type Kit } from '../../ui-test/fixtures'
import { loadPlugin } from '../../src/load'
import { startPreviewServer } from '../../src/preview-server'
import { DELIVERY, interviewDate } from '../../tests/fixtures/interview-date'

const root = mkdtempSync(join(tmpdir(), 'acb-ask-and-settle-ui-'))
base.afterAll(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [
  { name: '納期の確認', work: DELIVERY, day: '全部がこちらに届く日', first: '塗料' },
  { name: '面談の日程確認', work: interviewDate(root), day: '全員が会える日', first: '条件の面談' },
]
const SAID = '候補の日です。17日はいかがでしょうか。'

for (const { name, work, day, first } of WORKS) {
  const test = base.extend<{ kit: Kit }>({
    kit: async ({ page }, use) => {
      const server = await startPreviewServer(loadPlugin(work.dir, work.data))
      await use(await watch(page, server))
      await server.close()
    },
  })
  const open = async (kit: Kit) => {
    const f = await kit.open(name)
    const card = f.locator('.acb-ui-card')
    await expect(card).toContainText(first)
    return {
      f, card,
      button: (label: string) => card.getByRole('button', { name: label, exact: true }),
      big: card.locator('.acb-ui-card-big'),
      write: async (from: string, text: string | null, yes: string) => {
        await card.getByRole('button', { name: from, exact: true }).click()
        if (text !== null) await f.locator('dialog textarea').fill(text)
        await f.locator('dialog').getByRole('button', { name: yes, exact: true }).click()
        await expect(f.locator('dialog')).toHaveCount(0)
      },
    }
  }
  const fine = async (kit: Kit, text: string) => { expect(kit.problems()).toEqual([]); expect(strayEmptyValues(text)).toEqual([]) }

  test(`${name}: 相手の答えは、1行目を大きく、その下に相手の言葉。聞き直した後は「前に聞いた時の答え」としてだけ出る`, async ({ kit }) => {
    const { f, card, big, button, write } = await open(kit)
    await write('相手の答えを書く', `17日は候補の1つ。決まりかを聞く\n${SAID}`, '書いておく')
    await expect(big).toHaveText('相手の答え17日は候補の1つ。決まりかを聞く')
    await expect(card).toContainText(SAID)
    await expect(card.locator('[data-primary]')).toHaveCount(0)
    await expect(card.getByRole('button')).toHaveText(['この日で決める', 'もう一度聞く', `「${first}」を開く`])
    // What was read is the reason, already written.
    await write('もう一度聞く', null, '聞く文に戻す')
    await expect(big).toContainText('希望の日')
    await expect(big).not.toContainText('17日')
    await expect(button('この日で決める')).toHaveCount(0)
    await expect(card.locator('details')).toContainText('前に聞いた時の答え: 17日は候補の1つ。決まりかを聞く')
    expect((await f.locator('body').innerText()).split('くわしく')[0]).not.toContain('17日')
    await expect(card.locator('details')).not.toHaveAttribute('open')
    await fine(kit, await f.locator('body').innerText())
  })

  test(`${name}: 日を入れて決める。日を入れると青くなり、空と過ぎた日では決まらず、希望より遅い日はその場で分かる`, async ({ kit }) => {
    const { f, card, big, button, write } = await open(kit)
    await write('相手の答えを書く', '1月17日に決まり', '書いておく')
    await button('この日で決める').click()
    await expect(f.getByRole('alert')).toHaveText(`「${day}」を入れてください`)
    const blue = card.locator('[data-primary]')
    await card.getByLabel(day).fill('2025-01-17')
    await expect(blue).toHaveText(['この日で決める'])
    await button('この日で決める').click()
    await expect(f.getByRole('alert')).toHaveText('過ぎた日では決められません')
    await expect(blue).toHaveText(['この日で決める'])
    await card.getByLabel(day).fill('')
    await expect(blue).toHaveCount(0)
    await card.getByLabel(day).fill('2027-01-17')
    await expect(card.getByRole('status')).toHaveText('希望より2日遅い')
    await button('この日で決める').click()
    await expect(big).toHaveText(`${day}2027年1月17日（日）希望より2日遅い`)
    await fine(kit, await f.locator('body').innerText())
  })

  test(`${name}: 担当でない人には、だれの番かと仕事の名前のボタンだけ`, async ({ kit, page }) => {
    const { f, card } = await open(kit)
    await page.locator('#viewer').selectOption('u-ueda')
    await expect(card.getByRole('heading')).toHaveText('森（見本）の番です')
    await expect(card.getByRole('button')).toHaveText([`「${first}」を開く`])
    await expect(f.getByRole('list', { name: 'ほかの物' }).locator('li')).toContainText(['森（見本）の番です', '森（見本）の番です'])
    await fine(kit, await f.locator('body').innerText())
  })
}
