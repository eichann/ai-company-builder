/**
 * A screen written with the kit's parts and blocks (templates/plugin-repo/examples/deal-board), built by
 * `acb-kit build-ui` and opened in the preview's frame like any screen: nothing goes outside, the blocks keep their
 * promises (focus back, Enter while composing does not save, a failed save keeps what was typed). Run by `test:ui`.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Frame, type Page } from '@playwright/test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../../src/create'
import { loadPlugin } from '../../src/load'
import { startPreviewServer, type PreviewServer } from '../../src/preview-server'
import { writeUi } from '../../src/ui-build'
import { watch } from '../fixtures'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
let root = ''
let dir = ''
test.beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'acb-kit-built-'))
  dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  writeFileSync(join(dir, 'plugin.yaml'), yaml.replace('entry: ui/index.html', 'entry: ui/board.html'))
  mkdirSync(join(root, 'ui-src', 'sample-corporate-sales@0.1.0', 'board'), { recursive: true })
  cpSync(join(KIT, 'templates', 'plugin-repo', 'examples', 'deal-board', 'page.tsx'), join(root, 'ui-src', 'sample-corporate-sales@0.1.0', 'board', 'page.tsx'))
  const r = await writeUi(dir)
  expect(r.problems).toEqual([])
})
test.afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }) })

async function opened(page: Page): Promise<{ server: PreviewServer; frame: Frame; problems: () => string[] }> {
  const server = await startPreviewServer(loadPlugin(dir, SAMPLE_DATA))
  const kit = await watch(page, server)
  const screen = await kit.open('案件')
  await expect(screen.getByRole('heading', { name: '案件' })).toBeVisible()
  const frame = page.frames().find(f => f.url().includes('board.html'))!
  return { server, frame, problems: kit.problems }
}

test('部品と塊で書いて組み立てた画面が、枠の中で外へつながずに開き、値をその場で直すと操作が届いて、直すボタンに戻る', async ({ page }) => {
  const { server, frame, problems } = await opened(page)
  // A frame comes due before React draws (a busy machine): the screen's next frame runs before its update is on the page.
  await frame.evaluate(() => { window.requestAnimationFrame = (cb: FrameRequestCallback) => { cb(performance.now()); return 0 } })
  try {
    await frame.getByRole('button', { name: '次のアクションを直す' }).click()
    const box = frame.getByRole('textbox', { name: '次のアクション' })
    await box.fill('提案書を送る')
    await box.press('Enter')
    await expect(frame.getByRole('button', { name: '次のアクションを直す' })).toContainText('提案書を送る')
    await expect(frame.getByRole('button', { name: '次のアクションを直す' })).toBeFocused()
    expect(server.bridge.log.some(e => e.op === 'records.act' && e.ok)).toBe(true)
    expect(problems()).toEqual([])
  } finally { await server.close() }
})

test('日本語の変換中の Enter では決めず、保存に失敗したら入れた文を残して、入れていた所に戻る', async ({ page }) => {
  const { server, frame } = await opened(page)
  try {
    await frame.getByRole('button', { name: '次のアクションを直す' }).click()
    const box = frame.getByRole('textbox', { name: '次のアクション' })
    await box.fill('変換中の文')
    const before = server.bridge.log.length
    await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    await page.waitForTimeout(300)
    expect(server.bridge.log.length).toBe(before)
    await expect(box).toBeVisible()
    await frame.evaluate(() => { (window as unknown as { acb: { call: unknown } }).acb.call = async () => ({ ok: false, error: { code: 'OFFLINE' } }) })
    await box.press('Enter')
    await expect(frame.getByRole('alert')).toContainText('サーバーにつながりません')
    await expect(box).toHaveValue('変換中の文')
    await expect(box).toBeFocused()
  } finally { await server.close() }
})
