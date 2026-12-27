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
  { name: '備品の購入申請', work: GOODS, titles: ['会議室の椅子 2脚', 'プロジェクター', 'ホワイトボード', '延長コード 10本'], site: '備品の申請サイト', content: '金額（円）: 58,000', ok: { label: '金額（円）', small: '99,999', big: '150000', shown: '150,000', first: ['受け取る場所', '使う理由'], say: '10万円以上は、購入の承認者の OK が要ります' } },
  { name: '施設の利用申込み', work: facilityApply(root), titles: ['市民ホール 小会議室', '体育館', '調理室', '展示室'], site: '施設の予約サイト', content: '2027/02/10', ok: { label: '人数', small: '49', big: '80', shown: '80', first: ['使う日', '使う目的'], say: '50人以上は、施設の責任者の OK が要ります' } },
]

for (const { name, work, titles: [fresh, unsure, waiting, returned], site, content, ok } of WORKS) {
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
    await expect(next.locator('.next-what')).toHaveText('出し直さずに、終わりにしました')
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

  /** Press the words of a field and write there. */
  const write = async (f: Awaited<ReturnType<typeof open>>['f'], title: string, label: string, value: string) => {
    await f.locator('.content', { hasText: label }).locator('.acb-ui-edit-words').click()
    const field = f.getByLabel(`${title}の${label}`, { exact: true })
    await field.fill(value)
    await field.blur()
  }

  test(`${name}: OK が要る値は、書かずに OK を頼む。開き直しても待っていると分かり、待つ間は出すことも直すこともできない`, async ({ kit }) => {
    const { f, show, next, button, press } = await open(kit)
    await show(fresh)
    await write(f, fresh, ok.label, ok.small)
    await expect(f.locator('.content', { hasText: ok.label })).toContainText(ok.small)
    await write(f, fresh, ok.label, ok.big)
    await expect(f.locator('dialog')).toContainText(ok.say)
    await press('OK を頼む')
    await expect(next.locator('.next-what')).toHaveText('原（見本）さんの OK を待っています')
    for (const again of [false, true]) {
      if (again) { await kit.open(name); await show(fresh) }
      await expect(next.locator('.next-what')).toHaveText('原（見本）さんの OK を待っています')
      await expect(button('AI に入れてもらう')).toHaveCount(0)
      await expect(button('自分でサイトで出した')).toHaveCount(0)
      await expect(f.locator('.acb-ui-edit-words')).toHaveCount(0)
      await expect(f.locator('.content', { hasText: ok.label })).toContainText(ok.small)
    }
    expect((await kit.server.bridge.approveOk()).ok).toBe(true)
    await button('一覧へ').click()
    await kit.open(name)
    await show(fresh)
    await expect(f.locator('.content', { hasText: ok.label })).toContainText(ok.shown)
    await expect(button('AI に入れてもらう')).toBeVisible()
    await fine(kit, f)
  })

  test(`${name}: OK を出す人が自分の分を頼むと、ほかの人の OK を待つ`, async ({ kit }) => {
    kit.server.bridge.viewAs('u-hara')
    const { f, next, button, press } = await open(kit)
    await f.locator('#new-title').fill('承認者の分')
    await button('用意する').click()
    for (const label of ok.first) await write(f, '承認者の分', label, label === '使う日' ? '2027-02-20' : '見本')
    await write(f, '承認者の分', ok.label, ok.big)
    await press('OK を頼む')
    await expect(next.locator('.next-what')).toHaveText('管理者（見本）さんの OK を待っています')
    expect((await kit.server.bridge.approveOk(undefined, 'u-hara')).ok).toBe(false)
    expect((await kit.server.bridge.approveOk()).ok).toBe(true)
    await fine(kit, f)
  })

  test(`${name}: 開いたままの画面で、ほかの窓から頼んだ OK を待っていたら、押しても出ない`, async ({ kit }) => {
    const { f, show, next, button } = await open(kit)
    await show(fresh)
    const id = `${work.type}-000001`
    const { version } = (await kit.server.bridge.onFrameMessage({ id: 9, op: 'records.get', args: { recordId: id } }) as { data: { record: { version: number } } }).data.record
    const field = work.type === 'supply_request' ? 'amount' : 'headcount'
    await kit.server.bridge.onFrameMessage({ id: 10, op: 'records.request_ok', args: { recordId: id, action: 'set_contents', input: { expectedVersion: version, args: { [field]: Number(ok.big) } } } })
    await button('AI に入れてもらう').click()
    await expect(f.getByRole('alert')).toHaveText('OK を待っています。出るまで、サイトには出せません')
    await expect(next.locator('.next-what')).toHaveText('原（見本）さんの OK を待っています')
    expect(kit.calls().filter(c => c.op === 'runs.start' || c.op === 'records.act')).toEqual([])
    await fine(kit, f)
  })

  test(`${name}: OK を出す人が見る欄が空のうちは、OK を頼めない`, async ({ kit }) => {
    const { f, button } = await open(kit)
    await f.locator('#new-title').fill('新しい1件')
    await button('用意する').click()
    await write(f, '新しい1件', ok.label, ok.big)
    await expect(f.locator('body')).toContainText(`先に、${ok.first.join('と')}を書いてください`)
    expect(kit.calls().filter(c => c.op === 'records.request_ok')).toEqual([])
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
    await button('一覧へ').click()
    await show(fresh)
    await write(f, fresh, ok.label, ok.big)
    await expect(f.locator('dialog')).toContainText(ok.say)
    await shot('ask-ok')
    await f.locator('dialog').getByRole('button', { name: 'OK を頼む' }).click()
    await expect(f.locator('.next-what')).toContainText('OK を待っています')
    await shot('waiting-ok')
  })
}
