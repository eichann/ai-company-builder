/**
 * `acb-kit build-ui`: screens written in ui-src/ with the kit's parts and blocks, built into the plain files a package
 * carries. What the source may not do is refused before anything is built; `check` says when ui/ is not what the
 * source builds into; a build owns only the files it wrote.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SAMPLE_DIR } from '../src/create'
import { MANIFEST, sourceDirOf, uiBuildFindings, writeUi } from '../src/ui-build'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXAMPLE = readFileSync(join(KIT, 'templates', 'plugin-repo', 'examples', 'deal-board', 'page.tsx'), 'utf8')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** A plugin repository with the sample's version folder and one screen's source. */
function repo(pages: Record<string, string> = { board: EXAMPLE }) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ui-build-'))
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  for (const [name, text] of Object.entries(pages)) {
    mkdirSync(join(sourceDirOf(dir), name), { recursive: true })
    writeFileSync(join(sourceDirOf(dir), name, 'page.tsx'), text)
  }
  return dir
}

test('雛形の画面が組み立てられ、組み立てた ui/ はソースから組み直した物と同じ（check は何も言わない）', async () => {
  const dir = repo()
  const r = await writeUi(dir)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.written.sort(), ['acb-ui.json', 'board.css', 'board.html', 'board.js'])
  const manifest = JSON.parse(readFileSync(join(dir, 'ui', MANIFEST), 'utf8'))
  assert.deepEqual(Object.keys(manifest.files).sort(), ['board.css', 'board.js'])
  assert.deepEqual(await uiBuildFindings(dir), [])
})

test('組み立てた ui/ を手で1文字でも直すと、check が「組み立て直して」と言う', async () => {
  const dir = repo()
  await writeUi(dir)
  const js = join(dir, 'ui', 'board.js')
  writeFileSync(js, readFileSync(js, 'utf8').replace('records.query', 'records.querx'))
  const found = await uiBuildFindings(dir)
  assert.equal(found.length, 1)
  assert.match(found[0].message, /board\.js が、画面のソース（ui-src）から組み立てた物と違います/)
})

test('画面のソースは、外へつなぐ・色や決まった段に無い値を直に書く、のどれも組み立てる前に断られる', async () => {
  const cases: Array<[string, RegExp]> = [
    ["void fetch('/x')", /外へはつなげません/],
    ["const u = 'https://example.com/a.js'", /外へはつなげません/],
    ["const s = new WebSocket('ws://x')", /外へはつなげません/],
    ["const c = <p style={{ color: '#ff0000' }} />", /色を直に書いています/],
    ["const c = <p className=\"p-[13px]\" />", /決まった段に無い値/],
  ]
  for (const [line, said] of cases) {
    const dir = repo({ board: `${EXAMPLE}\n${line}\n` })
    const r = await writeUi(dir)
    assert.ok(r.problems.some(p => said.test(p.message)), `${line}: ${JSON.stringify(r.problems)}`)
    assert.equal(existsSync(join(dir, 'ui', 'board.js')), false, line)
  }
})

test('画面のソースが読めるのは React・キットの部品と塊・自分のファイルだけ（ほかのライブラリや版の外のファイルは断る）', async () => {
  for (const [line, said] of [["import 'tailwind-merge'", /「tailwind-merge」は読めません/], ["import '../../../sample-corporate-sales@0.1.0/ui/index.js'", /ui-src の外のファイル/]] as const) {
    const dir = repo({ board: `${line}\n${EXAMPLE}` })
    const r = await writeUi(dir)
    assert.ok(r.problems.some(p => said.test(p.message)), `${line}: ${JSON.stringify(r.problems)}`)
  }
  const own = repo({ board: `import { more } from './more/words'\nconsole.info(more)\n${EXAMPLE}` })
  mkdirSync(join(sourceDirOf(own), 'board', 'more'), { recursive: true })
  writeFileSync(join(sourceDirOf(own), 'board', 'more', 'words.ts'), "export const more = 'ok'\n")
  assert.deepEqual((await writeUi(own)).problems, [])
})

test('組み立ては自分が書いた物だけを持つ：書き手の HTML は上書きせず、要らなくなった画面の物だけを消す', async () => {
  const dir = repo({ board: EXAMPLE, second: EXAMPLE })
  writeFileSync(join(dir, 'ui', 'board.html'), '<!doctype html><title>書き手の物</title>')
  await writeUi(dir)
  assert.equal(readFileSync(join(dir, 'ui', 'board.html'), 'utf8'), '<!doctype html><title>書き手の物</title>')
  assert.ok(existsSync(join(dir, 'ui', 'second.js')))
  rmSync(join(sourceDirOf(dir), 'second'), { recursive: true })
  await writeUi(dir)
  assert.equal(existsSync(join(dir, 'ui', 'second.js')), false)
  assert.equal(existsSync(join(dir, 'ui', 'second.html')), true, '書き手の HTML（初めに書いた物も）は残す')
  assert.ok(existsSync(join(dir, 'ui', 'index.js')), '手で書いた画面には触らない')
})

test('同じ版の組み立てが2つ同時に動けば、後の方を断り、ui/ を書き換えない', async () => {
  const dir = repo()
  writeFileSync(join(sourceDirOf(dir), '.building'), '')
  const r = await writeUi(dir)
  assert.match(r.problems[0].message, /ほかでも動いています/)
  assert.equal(existsSync(join(dir, 'ui', 'board.js')), false)
})
