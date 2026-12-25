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
    return { f, card: (title: string) => f.locator('li').filter({ hasText: title }), press: (label: string) => f.getByRole('dialog').getByRole('button', { name: label, exact: true }).click() }
  }
  const fine = async (kit: Kit, f: Awaited<ReturnType<typeof open>>['f']) => {
    expect(kit.problems()).toEqual([])
    expect(strayEmptyValues(await f.locator('body').innerText())).toEqual([])
  }

  test(`${name}: 1件ごとに、どこで止まり次に何をするかが1行で出る。番号は出した日と一緒`, async ({ kit }) => {
    const { f, card } = await open(kit)
    await expect(card(fresh).locator('.where')).toHaveText(`まだ出していません。次は、「${site}」に出します。`)
    await expect(card(fresh)).toContainText(content)
    await expect(card(waiting).locator('.where')).toContainText('番号 R-0012（2026/12/18 に出した物）は、坂井（見本）さんが出し、承認を待っています。最後に見たのは')
    await expect(card(returned)).toContainText('使う部屋の名前を書いてください')
    // What may be on its way has no button that sends.
    await expect(card(unsure).locator('.where')).toContainText('確かめるまで、もう一度は出せません')
    await expect(card(unsure).getByRole('button')).toHaveText(['届いていた', '届いていなかった'])
    await fine(kit, f)
  })

  test(`${name}: AI に入れてもらうと、すぐ「届いたか確かめ中」になり、番号が入ると申請中`, async ({ kit }) => {
    const { f, card } = await open(kit)
    await card(fresh).getByRole('button', { name: 'AI に入れてもらう' }).click()
    await expect(card(fresh).locator('.acb-chip')).toHaveText('届いたか確かめ中')
    await expect(card(fresh).getByRole('button')).toHaveText(['AIへの相談を開く'])
    await expect(card(fresh).locator('.where')).toContainText('番号 R-0001（', { timeout: 15_000 })
    const acts = kit.calls().filter(c => c.op === 'records.act' || c.op === 'runs.start').map(c => [c.op, c.ok])
    expect(acts).toEqual([['runs.start', true], ['records.act', true]])
    await fine(kit, f)
  })

  test(`${name}: 差し戻しを直して、自分でサイトで出し直す。前の番号は出した日と一緒に残り、新しい番号と混ざらない`, async ({ kit }) => {
    const { f, card, press } = await open(kit)
    await card(waiting).getByRole('button', { name: '差し戻された' }).click()
    await press('差し戻された')
    await expect(f.getByRole('dialog')).toContainText('差し戻しの理由: 空のままにはできません')
    await f.getByLabel('差し戻しの理由').fill('日付が違います')
    await press('差し戻された')
    await expect(card(waiting)).toContainText('日付が違います')
    await card(waiting).getByRole('button', { name: '直して出し直す' }).click()
    await expect(card(waiting)).toContainText('前の番号: R-0012（2026/12/18）')
    await expect(card(waiting).locator('.where')).not.toContainText('R-0012')
    await card(waiting).getByRole('button', { name: '自分でサイトで出した' }).click()
    await f.getByLabel('番号', { exact: true }).fill('R-0020')
    await press('出した')
    await expect(card(waiting).locator('.where')).toContainText('番号 R-0020（')
    await expect(card(waiting)).toContainText('前の番号: R-0012（2026/12/18）')
    await card(waiting).getByRole('button', { name: '承認された' }).click()
    await f.getByText('終わった申請').click()
    await expect(card(waiting).locator('.where')).toContainText('が承認されました')
    await fine(kit, f)
  })

  test(`${name}: 新しく用意した1件が、中身が空のまま始まり、その場で書ける`, async ({ kit }) => {
    const { f, card } = await open(kit)
    await f.locator('#new-title').fill('新しい1件')
    await f.getByRole('button', { name: '用意する' }).click()
    await expect(card('新しい1件').locator('.acb-chip')).toHaveText('準備中')
    await expect(card('新しい1件')).toContainText('未記入')
    await expect(f.locator('#new-title')).toHaveValue('')
    await fine(kit, f)
  })
}
