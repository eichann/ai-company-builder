/**
 * `acb-kit build-ui`: screens written in ui-src/ with the kit's parts and blocks, built into the plain files a package
 * carries. What the source may not do is refused before anything is built; `check` says when ui/ is not what the
 * source builds into; a build owns only the files it wrote.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkFolder } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { CATALOG, MANIFEST, addParts, sourceDirOf, uiBuildFindings, writeUi } from '../src/ui-build'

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

test('部品（橋とトークン）の無い包みでも、組み立てが置く。check も、読む物が無い画面を止める', async () => {
  const dir = repo()
  for (const name of ['acb-bridge.js', 'acb-tokens.css']) rmSync(join(dir, 'ui', name), { force: true })
  const missing = checkFolder(dir, SAMPLE_DATA).findings.filter(f => f.rule === 'ui-file')
  assert.ok(missing.some(f => f.where.startsWith('ui/index.html') && f.message.includes('./acb-bridge.js')))
  assert.ok(missing.some(f => f.where.startsWith('ui/index.html') && f.message.includes('./acb-tokens.css')))
  const r = await writeUi(dir)
  assert.deepEqual(r.problems, [])
  assert.ok(r.written.includes('acb-bridge.js') && r.written.includes('acb-tokens.css'))
  assert.deepEqual(checkFolder(dir, SAMPLE_DATA).findings.filter(f => f.rule === 'ui-file'), [])
})

test('塊に無い部品は、ui-src の自分の .tsx に @acb/ui とトークンのクラスで作れる（そのクラスも CSS に入る）', async () => {
  const dir = repo({ board: "import { createRoot } from 'react-dom/client'\nimport { Stat } from '../parts/stat'\ncreateRoot(document.getElementById('root')!).render(<Stat label=\"今月\" value=\"12件\" />)\n" })
  mkdirSync(join(sourceDirOf(dir), 'parts'), { recursive: true })
  writeFileSync(join(sourceDirOf(dir), 'parts', 'stat.tsx'), "import { Card, cn } from '@acb/ui'\nexport const Stat = ({ label, value }: { label: string; value: string }) => (\n  <Card className={cn('grid gap-1 bg-ai-bg')}><span className=\"text-muted-foreground\">{label}</span><strong>{value}</strong></Card>\n)\n")
  const r = await writeUi(dir)
  assert.deepEqual(r.problems, [])
  assert.ok(!r.written.includes('parts.js'), 'a folder without page.tsx is not a screen')
  const style = readFileSync(join(dir, 'ui', 'board.css'), 'utf8')
  assert.match(style, /\.bg-ai-bg\b/)
  assert.match(readFileSync(join(dir, 'ui', 'board.js'), 'utf8'), /12件/)
})

test('@acb/ui に無い shadcn の部品は ui add でソースへ写し、そのライブラリごと組み立てられる（写した物は上書きしない）', async () => {
  const page = [
    "import { createRoot } from 'react-dom/client'",
    "import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs'",
    "import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../ui/dialog'",
    "import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'",
    "import { Command, CommandInput, CommandList, CommandItem } from '../ui/command'",
    "import { Calendar } from '../ui/calendar'",
    "createRoot(document.getElementById('root')!).render(<Tabs defaultValue=\"a\"><TabsList><TabsTrigger value=\"a\">予定</TabsTrigger></TabsList><TabsContent value=\"a\">",
    "  <Popover><PopoverTrigger>日付</PopoverTrigger><PopoverContent><Calendar mode=\"single\" /></PopoverContent></Popover>",
    "  <Dialog><DialogTrigger>探す</DialogTrigger><DialogContent><DialogTitle>探す</DialogTitle><Command><CommandInput /><CommandList><CommandItem>北浜精機</CommandItem></CommandList></Command></DialogContent></Dialog>",
    "</TabsContent></Tabs>)",
  ].join('\n')
  const dir = repo({ board: page })
  const added = addParts(dir, Object.keys(CATALOG))
  assert.deepEqual(added.problems, [])
  assert.equal(added.written.length, Object.keys(CATALOG).length)
  const r = await writeUi(dir)
  assert.deepEqual(r.problems, [])
  assert.match(readFileSync(join(dir, 'ui', 'board.css'), 'utf8'), /\[data-state="active"\]/)
  assert.deepEqual(await uiBuildFindings(dir), [])
  // The libraries' built code passes the frame's own checks too (no network, nothing the sandbox refuses).
  assert.deepEqual(checkFolder(dir, SAMPLE_DATA).findings.filter(f => f.severity === 'error' && f.where.startsWith('ui/board')).map(f => `${f.rule} ${f.message}`), [])
  // The copy is the writer's: a second add writes nothing over it.
  const mine = join(sourceDirOf(dir), 'ui', 'tabs.tsx')
  writeFileSync(mine, readFileSync(mine, 'utf8') + '\n// mine\n')
  assert.deepEqual(addParts(dir, ['tabs']).written, [])
  assert.match(readFileSync(mine, 'utf8'), /\/\/ mine/)
  assert.match(addParts(dir, ['carousel']).problems[0].message, /「carousel」という部品はキットにありません/)
})

test('部品のライブラリを足しても、ほかのライブラリ・外へつなぐ・値を直に書くは、今までどおり断る（状態の印 data-[…]: は通す）', async () => {
  const dir = repo({ board: "import { createRoot } from 'react-dom/client'\nimport { motion } from 'framer-motion'\ncreateRoot(document.getElementById('root')!).render(<motion.div className=\"data-[state=open]:bg-muted\" />)\n" })
  const refused = await writeUi(dir)
  assert.ok(refused.problems.some(p => /「framer-motion」は読めません/.test(p.message)))
  assert.ok(!refused.problems.some(p => /決まった段に無い値/.test(p.message)))
  const raw = repo({ board: "export const x = <p className=\"p-[13px] data-[state=open]:bg-[#fff]\" />\n" })
  assert.ok((await writeUi(raw)).problems.some(p => /決まった段に無い値/.test(p.message)))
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
  // An edited manifest never sends a removal outside ui/ or onto a file the build does not write.
  writeFileSync(join(dir, 'notes.txt'), '手元のメモ')
  const manifest = JSON.parse(readFileSync(join(dir, 'ui', MANIFEST), 'utf8'))
  manifest.files['../notes.txt'] = 'x'
  manifest.files['deal.html'] = 'x'
  writeFileSync(join(dir, 'ui', MANIFEST), JSON.stringify(manifest))
  await writeUi(dir)
  assert.ok(existsSync(join(dir, 'notes.txt')))
  assert.ok(existsSync(join(dir, 'ui', 'deal.html')))
})

test('同じ版の組み立てが2つ同時に動けば、後の方を断り、ui/ を書き換えない（止まった組み立ての印は引き継ぐ）', async () => {
  const dir = repo()
  writeFileSync(join(sourceDirOf(dir), '.building'), String(process.pid))
  const r = await writeUi(dir)
  assert.match(r.problems[0].message, /ほかでも動いています/)
  assert.equal(existsSync(join(dir, 'ui', 'board.js')), false)
  writeFileSync(join(sourceDirOf(dir), '.building'), '2147483646')
  assert.deepEqual((await writeUi(dir)).problems, [])
  assert.equal(existsSync(join(sourceDirOf(dir), '.building')), false)
})

test('手で書いた画面と同じ名前の画面は、組み立てで書き換えずに断る', async () => {
  const dir = repo({ index: EXAMPLE })
  const before = readFileSync(join(dir, 'ui', 'index.js'), 'utf8')
  const r = await writeUi(dir)
  assert.match(r.problems[0].message, /手で書いた物なので/)
  assert.equal(readFileSync(join(dir, 'ui', 'index.js'), 'utf8'), before)
})

test('ui-src の中のリンクで外のファイルを読む・tsconfig で読み替える、はどちらも断られる', async () => {
  const dir = repo()
  const outside = join(dirname(dir), 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'x.ts'), "import 'tailwind-merge'\nexport const x = 1\n")
  symlinkSync(outside, join(sourceDirOf(dir), 'board', 'link'))
  writeFileSync(join(sourceDirOf(dir), 'board', 'page.tsx'), `import { x } from './link/x'\nconsole.info(x)\n${EXAMPLE}`)
  assert.ok((await writeUi(dir)).problems.some(p => /ui-src の外のファイル/.test(p.message)))
  const paths = repo({ board: `import 'lodash-like'\n${EXAMPLE}` })
  writeFileSync(join(dirname(paths), 'tsconfig.json'), JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { 'lodash-like': ['./outside.ts'] } } }))
  assert.ok((await writeUi(paths)).problems.some(p => /「lodash-like」は読めません/.test(p.message)))
})

test('組み立てた画面のソースが無くなったら、check は通さずに言う', async () => {
  const dir = repo()
  await writeUi(dir)
  rmSync(sourceDirOf(dir), { recursive: true })
  const found = await uiBuildFindings(dir)
  assert.equal(found.length, 1)
  assert.match(found[0].message, /画面のソース（ui-src\/sample-corporate-sales@0\.1\.0\/）がありません/)
})

test('初めの組み立てが途中で止まっても、次の組み立ては自分が書いた物を手で書いた物と取り違えない', async () => {
  const dir = repo()
  await writeUi(dir)
  // As if a first build stopped after its first manifest and its script: the stylesheet was never moved in.
  const manifest = JSON.parse(readFileSync(join(dir, 'ui', MANIFEST), 'utf8'))
  rmSync(join(dir, 'ui', 'board.css'))
  writeFileSync(join(dir, 'ui', MANIFEST), JSON.stringify({ ...manifest, files: { 'board.js': 'x', 'board.css': 'x' } }))
  assert.deepEqual((await writeUi(dir)).problems, [])
  assert.deepEqual(await uiBuildFindings(dir), [])
})

test('無い名前の色やトークンを書いた画面は、組み立てた上で、どこかを知らせる。ある名前には何も言わない', async () => {
  const page = (cls: string, style = '') => `import { createRoot } from 'react-dom/client'\ncreateRoot(document.getElementById('app')!).render(<p className="${cls}"${style}>見本</p>)\n`
  const known = repo({ board: page('m-0 rounded-md bg-warning-bg text-muted-foreground hover:bg-ai-bg bg-primary/50 border border-solid border-border text-small text-left', " id=\"text-search\" style={{ color: 'var(--color-text)' }}") })
  assert.deepEqual((await writeUi(known)).notices, [])
  const dir = repo({ board: page('text-small bg-waiting hover:text-sad data-[state=on]:border-nothing', " style={{ color: 'var(--color-nowhere)', fill: 'var(--color-nowhere, red)' }}") })
  const r = await writeUi(dir)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.notices!.map(n => [n.where, n.severity]), [['ui-src/sample-corporate-sales@0.1.0/board/page.tsx:2', 'warning']])
  for (const name of ['bg-waiting', 'hover:text-sad', 'data-[state=on]:border-nothing', '--color-nowhere']) assert.ok(r.notices![0].message.includes(`「${name}」`), name)
  assert.ok(!r.notices![0].message.includes('text-small'))
  assert.deepEqual(await uiBuildFindings(dir), r.notices, 'check も同じことを言う')
})
