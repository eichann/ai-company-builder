/**
 * A demo step that plays a site sample (src/demo/site/): what the script may say and what the exported page may hold.
 * How it plays in a browser: ui-test/self/demo-site.spec.ts. Every site here is fictional.
 */
import { strict as assert } from 'node:assert'
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readDemoScript } from '../src/demo/script'
import { demoPieces } from '../src/demo/pieces-built'
import { recordedWords, sitePlayFiles } from '../src/demo/site/play'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SAMPLE = join(KIT, 'sample-approval')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

type Edit = (text: string) => string
/** The sample's demo with its files changed, read. */
function read(edits: { script?: Edit; site?: Edit; skill?: Edit } = {}) {
  const root = makeTempDir('acb-kit-demo-site-')
  roots.push(root)
  cpSync(join(SAMPLE, 'demo'), root, { recursive: true })
  const change = (file: string, edit?: Edit) => {
    if (!edit) return
    const before = readFileSync(join(root, file), 'utf8')
    const now = edit(before)
    assert.notEqual(now, before, `${file} was not changed`)
    writeFileSync(join(root, file), now)
  }
  change('script.yaml', edits.script)
  change('sites/request/site.yaml', edits.site)
  change('sites/request/browser.yaml', edits.skill)
  const loaded = loadPlugin(join(SAMPLE, 'sample-buying@0.1.0'), join(SAMPLE, 'sample-buying.sample.json'))
  return readDemoScript(join(root, 'script.yaml'), loaded, slotsOf(loaded))
}
const problems = (edits: Parameters<typeof read>[0]) => { const r = read(edits); return r.ok ? '' : r.problems.join('\n') }

test('the step is made ready: what is entered, what must be sent, the person\'s card, then what is read; the entrance once', () => {
  const r = read()
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  const [send, look] = r.script.steps.flatMap(s => (s.browser ? [s.browser] : []))
  assert.equal(send.from, 'hearing')
  assert.ok(send.signIn !== null && look.signIn === null)
  const page = send.pages[0]
  assert.ok(page.kind === 'send')
  assert.deepEqual(page.sent, { item: '会議室の椅子 2脚', price: '58000', place: '本社の受付', reason: '会議室の席が足りないため', kind: 'supply' })
  assert.deepEqual(page.card, {
    lines: [{ heading: '金額', value: '58,000 円' }, { heading: '品名', value: '会議室の椅子 2脚' }, { heading: '受け取る場所', value: '本社の受付' }, { heading: '使う理由', value: '会議室の席が足りないため' }],
    fixed: 1, button: '申請する',
  })
  assert.equal(page.number, 'R-0001')
  assert.ok(look.pages[0].kind === 'read')
  assert.deepEqual(look.pages[0].reads.map(x => x.value), ['R-0001', '承認済み'])
})

test('what does not fit is refused in words before anything is written', () => {
  assert.match(problems({ script: t => t.replace('site: request', 'site: other') }), /「other」は、台本の sites で読めていません/)
  assert.match(problems({ script: t => t.replace('[/requests/new]', '[/requests/nowhere]') }), /ページ「\/requests\/nowhere」がありません/)
  assert.match(problems({ script: t => t.replace('品名: 会議室', '品目: 会議室') }), /「品名」に入れる値を[\s\S]*「品目」は、開くページのどの見出しにもありません/)
  assert.match(problems({ script: t => t.replace('本社の受付', '屋上') }), /「屋上」は選べません（本社の受付・倉庫）/)
  assert.match(problems({ script: t => t.replace('金額: 58000', '金額: 五万円') }), /数字だけで書いてください/)
  assert.match(problems({ script: t => t.replace(', 状態: 承認済み', '') }), /「状態」に出す値を、values に/)
  assert.match(problems({ script: t => t.replace('[/requests/new]', '[/requests/new, /requests/new]') }), /1 回までです/)
  assert.match(problems({ script: t => t.replace('    browser:', '    press: { button: 登録する }\n    browser:') }), /browser の手順には press を書けません/)
  assert.match(problems({ script: t => t.replace('    browser:', '    clock: "08:00"\n    browser:') }), /人が始める仕事だけです/)
  assert.match(problems({ skill: t => t.replace('path: /requests', 'path: /elsewhere') }), /どの書き込み先にも合いません/)
  // A promised value the page has no place for would be refused by the app, never sent empty.
  assert.match(problems({ site: t => t.replace(/ {6}- \{ name: price.*\n/, ''), script: t => t.replace('金額: 58000, ', '') }), /「金額」の欄（price）がありません/)
  // The sample sends no file: a step that would only look as if it did is not shown.
  assert.match(problems({ site: t => t.replace('kind: textarea', 'kind: file'), skill: t => t.replace(', reason]', ']').replace(', reason: 使う理由', ''), script: t => t.replace(', 使う理由: 会議室の席が足りないため', '') }), /ファイルの欄は、デモではまだ見せられません/)
})

test('a sample made from a recording: refused after the day its recording is gone, its words listed for the FDE; an imagined one lists none', () => {
  assert.match(problems({ site: t => t.replace('from: hearing', 'from: recording\nexpires: 2020-01-01') }), /期限（2020-01-01）が過ぎた/)
  const shown = read({ site: t => t.replace('from: hearing', 'from: recording\nexpires: 2999-01-01') })
  assert.ok(shown.ok)
  for (const w of ['受け取る場所', '金額', 'supply']) assert.ok(recordedWords(shown.script.sites).includes(w), w)
  // Both files are among what the export looks through for a real address or number.
  assert.deepEqual(shown.script.sources.map(s => s.where), ['台本', 'request/site.yaml', 'request/browser.yaml'])
  assert.equal(shown.script.steps.find(s => s.browser)!.browser!.from, 'recording')
  const imagined = read()
  assert.ok(imagined.ok)
  assert.deepEqual(recordedWords(imagined.script.sites), [])
})

test('the exported part holds no site address and no policy of its own, and every script that runs is listed for its hash', () => {
  const r = read({ skill: t => t.replace('request.acb-twin.test', 'real-site.example.com') })
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  const files = sitePlayFiles(r.script.steps, '__SLOT__', demoPieces())!
  const html = files.html("default-src 'none'")
  assert.doesNotMatch(html, /real-site|acb-twin\.test|__SLOT__|connect-src/)
  const plays = JSON.parse(/id="acb-demo-sites">([\s\S]*?)<\/script>/.exec(html)![1]) as Record<string, { signIn: string | null; pages: Array<{ html: string }> }>
  const pages = Object.values(plays).flatMap(p => [...(p.signIn ? [p.signIn] : []), ...p.pages.map(x => x.html)])
  assert.equal(pages.length, 3)
  for (const page of pages) {
    assert.ok(page.includes(`content="default-src 'none'"`))
    for (const [, body] of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.ok(files.scripts.includes(body))
  }
  assert.equal(sitePlayFiles(r.script.steps.filter(s => !s.browser), '__SLOT__', demoPieces()), null)
})

test('the kit\'s own code names no sample\'s site: a new site is a new declaration, never new code', () => {
  const words = ['備品', '研修', '稟議', '受講', '発注', '会議室', 'request.acb-twin', 'training', 'ringi.acb-twin']
  const code = [join(KIT, 'src', 'browser'), join(KIT, 'src', 'demo', 'site')].flatMap(d => readdirSync(d).map(f => join(d, f)))
  assert.ok(code.length >= 7)
  for (const f of code) {
    // A comment's example may name a made-up one; the code may not.
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const w of words) assert.ok(!text.includes(w), `${f}: ${w}`)
  }
})

test('a table in a demo step: rows in the script, told by how many there are; a wrong row is refused', () => {
  const site = (t: string) => t.replace(/shows:/, 'shows:\n      - { name: parts, label: 分けて届く物, columns: [品目, 届く日] }')
  const script = (rows: string) => (t: string) => t.replace('状態: 承認済み', `状態: 承認済み, 分けて届く物: ${rows}`)
  const r = read({ site, script: script('[[椅子, 1月8日], [机, 1月9日]]') })
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  const page = r.script.steps.flatMap(s => (s.browser ? [s.browser] : [])).at(-1)!.pages[0]
  assert.ok(page.kind === 'read')
  assert.deepEqual(page.reads[0], { name: 'parts', label: '分けて届く物', value: '2 行の表' })
  assert.match(page.html, /<td>1月9日<\/td>/)
  assert.match(problems({ site, script: script('[[椅子]]') }), /値の数（1）が見出しの数（2）と違います/)
  assert.match(problems({ site }), /「分けて届く物」に出す値を、values に/)
})
