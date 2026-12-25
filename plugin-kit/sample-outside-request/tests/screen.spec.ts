/** The outside-request sample's screen, on the sample's work and on an unlike one made from it by its words alone. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, strayEmptyValues, test as base, watch, type Kit } from '../../ui-test/fixtures'
import { loadPlugin } from '../../src/load'
import { startPreviewServer } from '../../src/preview-server'
import { demoRunsFor } from '../../src/demo/runs-for'
import { GOODS, facilityApply } from '../../tests/fixtures/facility-apply'

const root = mkdtempSync(join(tmpdir(), 'acb-outside-request-ui-'))
base.afterAll(() => rmSync(root, { recursive: true, force: true }))
const WORKS = [
  { name: '備品の購入申請', work: GOODS, titles: ['会議室の椅子 2脚', 'プロジェクター', 'ホワイトボード', '延長コード 10本'], site: '備品の申請サイト', content: '金額（円）: 58,000' },
  { name: '施設の利用申込み', work: facilityApply(root), titles: ['市民ホール 小会議室', '体育館', '調理室', '展示室'], site: '施設の予約サイト', content: '2027/02/10' },
]

for (const { name, work, titles: [fresh, unsure, waiting, returned], site, content } of WORKS) {
  const test = base.extend<{ kit: Kit }>({
    kit: async ({ page }, use) => {
      const loaded = loadPlugin(work.dir, work.data)
      const server = await startPreviewServer(loaded, { runs: demoRunsFor(work.dir, loaded) })
      await use(await watch(page, server))
      await server.close()
    },
  })
  const open = async (kit: Kit) => {
    const f = await kit.open(name)
    await expect(f.getByRole('heading', { name })).toBeVisible()
    return {
      f,
      line: (title: string) => f.locator('.line').filter({ hasText: title }),
      show: (title: string) => f.getByRole('button', { name: title, exact: true }).click(),
      next: f.getByRole('region', { name: '次にすること' }),
      step: (at: string) => f.locator(`.steps li[data-at="${at}"]`),
      button: (label: string) => f.getByRole('button', { name: label, exact: true }),
      // The window that asks (a red one is an `alertdialog`).
      press: (label: string) => f.locator('dialog').getByRole('button', { name: label, exact: true }).click(),
    }
  }
  const fine = async (kit: Kit, f: Awaited<ReturnType<typeof open>>['f']) => {
    expect(kit.problems()).toEqual([])
    expect(strayEmptyValues(await f.locator('body').innerText())).toEqual([])
  }

  test(`${name}: 一覧は、自分の番の物が上、待っている物が下。どの行も「次にすること」だけで、状態の言葉は無い`, async ({ kit }) => {
    const { f, line } = await open(kit)
    await expect(f.getByRole('list', { name: 'あなたの番' }).locator('.line')).toHaveText([`${returned}差し戻しを直す`, `${unsure}${site}に届いているか確かめる`, `${fresh}${site}に出す`])
    await expect(f.getByRole('list', { name: '待っている物' }).locator('.line')).toHaveText([`${waiting}承認を待っています（2026/12/18 から）`])
    await expect(line(unsure)).not.toContainText('確かめ中')
    await fine(kit, f)
  })

  test(`${name}: ほかの人が見る時だけ、だれがするかの名前が付く`, async ({ kit, page }) => {
    const { f, line } = await open(kit)
    await page.locator('#viewer').selectOption('u-hara')
    await expect(f.getByRole('list', { name: 'あなたの番' })).toHaveCount(0)
    await expect(line(fresh)).toContainText(`坂井（見本）さんが${site}に出す`)
    await fine(kit, f)
  })

  test(`${name}: 待っている1件は、いつから待っているかと、済んだ段の日付・番号が出る`, async ({ kit }) => {
    const { f, show, next, step } = await open(kit)
    await show(waiting)
    await expect(next.locator('.next-what')).toHaveText('承認を待っています（2026/12/18 から）')
    // What is pressed every time stands alone; the rest is one press away.
    await expect(next.getByRole('button')).toHaveText(['まだ待っている', '承認された', '差し戻された'])
    await next.getByText('ほか').click()
    await expect(next.getByRole('button')).toHaveText(['まだ待っている', '承認された', '差し戻された', '番号を直す', '取り下げた'])
    await expect(step('done')).toHaveText([/中身を用意する　2026\/12\/17/, /に出す　2026\/12\/18番号 R-0012（坂井（見本）さんが出しました）/])
    await expect(step('now')).toHaveText(/承認を待つ　今ここ/)
    await fine(kit, f)
  })

  test(`${name}: 届いたか分からない1件には、出すボタンが無い`, async ({ kit }) => {
    const { f, show, next } = await open(kit)
    await show(unsure)
    await expect(next).toContainText('確かめるまで、もう一度は出せません')
    await expect(next.getByRole('button')).toHaveText(['届いていた', '届いていなかった'])
    await fine(kit, f)
  })

  test(`${name}: AI に入れてもらうと、すぐ出すボタンが消え、番号が入ると承認待ちになる`, async ({ kit }) => {
    const { f, show, next, step, button } = await open(kit)
    await show(fresh)
    await expect(f.locator('body')).toContainText(content)
    await button('AI に入れてもらう').click()
    await expect(next.getByRole('button')).toHaveText(['AIへの相談を開く'])
    await expect(next).toContainText('承認を待っています', { timeout: 15_000 })
    await expect(step('done').nth(1)).toContainText('番号 R-0001')
    expect(kit.calls().filter(c => c.op === 'records.act' || c.op === 'runs.start').map(c => [c.op, c.ok])).toEqual([['runs.start', true], ['records.act', true]])
    await fine(kit, f)
  })

  test(`${name}: 差し戻されると前の段へ戻り、理由が出る。出し直すと、前の番号は残り、新しい番号と混ざらない`, async ({ kit }) => {
    const { f, show, next, step, button, press } = await open(kit)
    await show(waiting)
    await button('差し戻された').click()
    await press('差し戻された')
    await expect(f.locator('dialog')).toContainText('差し戻しの理由: 空のままにはできません')
    await f.getByLabel('差し戻しの理由').fill('日付が違います')
    await press('差し戻された')
    await expect(step('now')).toContainText('差し戻しを直す')
    await expect(next).toContainText('理由: 日付が違います')
    await button('直して出し直す').click()
    await expect(next).toContainText(`直して、${site}に出し直す`)
    await expect(next).toContainText('理由: 日付が違います')
    await expect(step('later').first()).toContainText('前に出した番号: R-0012（2026/12/18 に出した物）')
    await button('自分でサイトで出した').click()
    await f.getByLabel('番号', { exact: true }).fill('R-0020')
    await press('出した')
    await expect(step('done').nth(1)).toContainText('番号 R-0020')
    await expect(step('done').nth(1)).toContainText('前に出した番号: R-0012（2026/12/18 に出した物）')
    // The look at the first one is not told as a look at this one.
    await expect(next).not.toContainText('2026/12/21')
    await button('承認された').click()
    await expect(next).toContainText('承認されました')
    await expect(step('done')).toHaveCount(4)
    await fine(kit, f)
  })

  test(`${name}: 出し直すのをやめた時、前に出した物を取り下げたとは言わない`, async ({ kit }) => {
    const { f, show, next, button, press } = await open(kit)
    await show(returned)
    await button('直して出し直す').click()
    await next.getByText('ほか').click()
    await button('出すのをやめる').click()
    await press('出すのをやめる')
    await expect(next.locator('.next-what')).toHaveText('終わりにしました（最後の番号は R-0009）')
    await fine(kit, f)
  })

  test(`${name}: 終わりの押し間違いは、「ほか」から申請中に戻せる。一度も出していない物には出ない`, async ({ kit }) => {
    const { f, show, next, button, press } = await open(kit)
    await show(waiting)
    await button('承認された').click()
    await expect(next).toContainText('承認されました')
    await expect(next.getByRole('button')).toHaveCount(0)
    await next.getByText('ほか').click()
    await button('押し間違いを戻す').click()
    await press('申請中に戻す')
    await expect(next).toContainText('承認を待っています（2026/12/18 から）')
    await next.getByText('ほか').click()
    await button('取り下げた').click()
    await press('取り下げた')
    await expect(next).toContainText('取り下げました')
    await next.getByText('ほか').click()
    await button('押し間違いを戻す').click()
    await expect(f.getByLabel('番号', { exact: true })).toHaveValue('R-0012')
    await press('申請中に戻す')
    await expect(next).toContainText('承認を待っています（2026/12/18 から）')
    await button('一覧へ').click()
    await show(fresh)
    await next.getByText('ほか').click()
    await button('出すのをやめる').click()
    await press('出すのをやめる')
    await expect(next).toContainText('出さずにやめました')
    await expect(next.getByText('ほか')).toHaveCount(0)
    await fine(kit, f)
  })

  test(`${name}: 新しく用意した1件は、中身を書くまで AI に渡せない`, async ({ kit }) => {
    const { f, next, step, button } = await open(kit)
    await f.locator('#new-title').fill('新しい1件')
    await button('用意する').click()
    await expect(next).toContainText('申請の中身を書く')
    await expect(step('now')).toContainText('中身を用意する')
    await expect(button('AI に入れてもらう')).toHaveCount(0)
    await fine(kit, f)
  })

  // The pictures a person judges by: under way, waiting, sent back.
  test(`${name}: 場面の絵`, async ({ kit, page }) => {
    test.skip(!process.env.ACB_KIT_SCENES, 'ACB_KIT_SCENES に置き場所を書いた時だけ')
    const { f, show, button } = await open(kit)
    const shot = (scene: string) => page.locator('#frame').screenshot({ path: join(process.env.ACB_KIT_SCENES!, `${work.type}-${scene}.png`) })
    await shot('list')
    for (const [scene, title] of [['under-way', fresh], ['waiting', waiting], ['sent-back', returned]] as const) {
      await show(title)
      await expect(f.locator('.steps')).toBeVisible()
      await shot(scene)
      await button('一覧へ').click()
    }
    await show(waiting)
    await button('承認された').click()
    await f.getByText('ほか').click()
    await expect(button('押し間違いを戻す')).toBeVisible()
    await shot('ended')
  })
}
