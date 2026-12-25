/** What people's corrections taught (src/lessons/): only a person's press adds a rule, what it may hold, what is counted, and that the looking AI never hears of it. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, beforeEach, test } from 'node:test'
import { decidedCommand, rulesCommand, rulesNotes, type DecidedInput } from '../src/lessons/command'
import { MOST_RULES, idOf, proposalProblems, readRules, rulesFile, writeRules, type Rules } from '../src/lessons/rules'
import { servePressPage } from '../src/press-page'
import { loadSampleData } from '../src/sample-data'

const KIT = join(import.meta.dirname, '..')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const told = { log: console.log, error: console.error }
beforeEach(() => { delete process.env.CI; console.log = console.error = () => {} })
afterEach(() => { Object.assign(console, told) })
/** Two businesses that have nothing in common, each in a repository of its own. */
const PLUGINS = [['sample-acb-only', 'sample-time-sheet'], ['sample-approval', 'sample-buying']] as const
function copied([from, id]: readonly [string, string] = PLUGINS[0]) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-lessons-'))
  roots.push(root)
  cpSync(join(KIT, from), root, { recursive: true })
  const dir = join(root, `${id}@0.1.0`)
  const data = join(root, `${id}.sample.json`)
  const pages: string[] = []
  /** `press`: what the person answers; none: the page is left alone. */
  const decide = (input: DecidedInput, press?: number[]) => decidedCommand(dir, data, input, async url => {
    pages.push(await (await fetch(url)).text())
    if (press) await fetch(`${url}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keep: press }) })
    return true
  }, press ? 1 : 0.005)
  const redraw = (n: number) => writeFileSync(join(dir, 'ui', 'note.css'), `/* ${n} */`)
  return { dir, data, file: rulesFile(dir), decide, redraw, pages }
}
const propose = (...texts: string[]) => JSON.stringify(texts.map(text => ({ text, kind: 'lines' })))
const RIGHT = '金額は、右の端をそろえて並べる'
const SHORT = '表の見出しは、短い言葉にする'

test('決まりになるのは、人が［次からも守る］を押した物だけ。今回だけ・返事なしでは足されず、1つの画面で2回は聞かない', async () => {
  for (const plugin of PLUGINS) {
    const p = copied(plugin)
    assert.equal(await p.decide({ propose: propose(RIGHT) }), 0)
    assert.deepEqual(readRules(p.file).rules, [], 'left alone')
    assert.equal(await p.decide({ propose: propose(RIGHT, SHORT) }, [1]), 0)
    assert.deepEqual(readRules(p.file).rules.map(r => r.text), [SHORT])
    assert.ok(p.pages[1].includes(RIGHT) && p.pages[1].includes(SHORT), 'both shown whole before the press')
    await p.decide({ propose: propose(RIGHT) }, [0])
    assert.equal(p.pages.length, 2, 'answered for this screen already')
    p.redraw(1)
    await p.decide({ propose: propose(RIGHT) }, [])
    assert.deepEqual(readRules(p.file).rules.map(r => r.text), [SHORT])
    assert.match(rulesNotes(p.dir).join('\n'), new RegExp(SHORT))
  }
})

test('案が無ければ、何も開かず、覚えた物が無いプラグインにはファイルも作らない。CI では動かない', async () => {
  const p = copied()
  assert.equal(await p.decide({}), 0)
  assert.equal(p.pages.length + Number(existsSync(p.file)), 0)
  process.env.CI = 'true'
  assert.equal(await p.decide({ propose: propose(RIGHT) }, [0]), 1)
  assert.equal(p.pages.length, 0)
})

test('数えるのは画面が決まった時だけ、同じ形の画面は1回。また言われたら回数を足し、言われずに決まった数は数え直す', async () => {
  const p = copied()
  await p.decide({ propose: propose(RIGHT, SHORT) }, [0, 1])
  const now = () => Object.fromEntries(readRules(p.file).rules.map(r => [r.text, [r.again, r.kept.length]]))
  assert.deepEqual(now(), { [RIGHT]: [0, 0], [SHORT]: [0, 0] })
  p.redraw(1)
  await p.decide({})
  await p.decide({ again: idOf(RIGHT) })
  assert.deepEqual(now(), { [RIGHT]: [0, 1], [SHORT]: [0, 1] }, 'the same screens are one decision')
  for (const n of [2, 3, 4]) { p.redraw(n); await p.decide({ again: idOf(RIGHT) }) }
  assert.deepEqual(now(), { [RIGHT]: [3, 0], [SHORT]: [0, 1] })
  assert.match(rulesNotes(p.dir).join('\n'), new RegExp(`${RIGHT}.*直すか、やめる候補`))
  assert.equal(await p.decide({ again: 'ffffff' }), 1)
})

test('見本の記録・人の名前・宛先・番号の入った案は、人に見せる前に断る。どこにも書かない', async () => {
  for (const plugin of PLUGINS) {
    const p = copied(plugin)
    const sample = loadSampleData(p.data)
    const name = sample.people[0].name.replace(/（.*/, '')
    const amount = sample.records.flatMap(r => Object.values(r.fields ?? {})).find(v => typeof v === 'number' && v >= 1000)
    const bad = [`${name}さんの欄を上に置く`, `「${sample.records.map(r => r.title).sort((a, b) => b.length - a.length)[0]}」を一番上に置く`, '困った時は hanako@real-company.co.jp と書く', '電話 03-1234-5678 を出す', 'あ'.repeat(121), '1行目\n2行目', ...(amount ? [`${amount.toLocaleString('en-US')}円を大きく出す`] : [])]
    for (const text of bad) assert.equal(await p.decide({ propose: propose(text) }, [0]), 1, text)
    assert.equal(await p.decide({ propose: propose('あ', 'い', 'う') }, [0]), 1, 'three at once')
    assert.equal(await p.decide({ propose: JSON.stringify([{ text: RIGHT, kind: 'lines', said: '元の言葉' }]) }, [0]), 1, 'a key of its own')
    assert.equal(p.pages.length + Number(existsSync(p.file)), 0)
    const english = { ...sample, records: [{ ...sample.records[0], title: 'AcmeCorp renewal' }] }
    assert.match(proposalProblems([{ text: 'AcmeCorp の行を上に出す', kind: 'list' }], full(0), english, '').join(), /AcmeCorp/)
    assert.deepEqual(proposalProblems([{ text: '担当の名前は、右の上に出す', kind: 'lines' }], full(0), sample, ''), [], 'a word of every screen')
  }
})

const full = (n: number): Rules => ({ form: 1, stopped: [], screens: {}, rules: Array.from({ length: n }, (_, i) => `決まり その${i}`).map(text => ({ id: idOf(text), text, kind: 'words' as const, since: '2026-12-25', again: 0, kept: [] })) })

test('守る決まりは10個まで。いっぱいなら、今ある決まりの代わりだけを出せて、押すと入れ替わる', async () => {
  const p = copied()
  writeRules(p.file, full(MOST_RULES))
  assert.equal(await p.decide({ propose: propose(RIGHT) }, [0]), 1)
  const old = readRules(p.file).rules[3]
  await p.decide({ propose: JSON.stringify([{ text: RIGHT, kind: 'lines', replaces: old.id }]) }, [0])
  assert.ok(p.pages[0].includes(old.text))
  const now = readRules(p.file)
  assert.equal(now.rules.length, MOST_RULES)
  assert.ok(now.stopped.includes(old.id) && !readFileSync(p.file, 'utf8').includes(old.text) && now.rules.some(r => r.text === RIGHT))
  assert.match(proposalProblems([{ text: old.text, kind: 'words' }], full(4), loadSampleData(p.data), '')[0] ?? '', /同じ文/)
})

test('聞いている間に決まりが増えても、10個を超えない', async () => {
  const p = copied()
  writeRules(p.file, full(MOST_RULES - 1))
  const r = await decidedCommand(p.dir, p.data, { propose: propose(RIGHT) }, async url => {
    writeRules(p.file, full(MOST_RULES))
    await fetch(`${url}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"keep":[0]}' })
    return true
  }, 1)
  assert.deepEqual([r, readRules(p.file).rules.length], [1, MOST_RULES])
})

test('同じ画面のページが2つ開いても、答えは先の1つだけ。日本語の名前の画面も覚えられる', async () => {
  const p = copied()
  const page = join(p.dir, 'ui', '一覧 表.html')
  cpSync(join(p.dir, 'ui', 'index.html'), page)
  const screen = 'ui/一覧 表.html'
  const late = await decidedCommand(p.dir, p.data, { screen, propose: propose(RIGHT) }, async url => {
    assert.equal(await p.decide({ screen, propose: propose(SHORT) }, [0]), 0)
    await fetch(`${url}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"keep":[0]}' })
    return true
  }, 1)
  assert.equal(late, 1)
  assert.deepEqual(readRules(p.file).rules.map(r => r.text), [SHORT])
  assert.equal(readRules(p.file).screens[screen].asked, true)
})

test('値を書き忘れた指定は「なし」として数えない', () => {
  const p = copied()
  writeRules(p.file, full(1))
  const before = readFileSync(p.file, 'utf8')
  const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'decided', p.dir, '--again'], { encoding: 'utf8', env: { ...process.env, CI: '' } })
  assert.equal(r.status, 2, r.stderr)
  assert.equal(readFileSync(p.file, 'utf8'), before)
})

test('ファイルに置けるのは決めた欄だけ。知らない欄や、手で変えた文があれば読まず、上書きもしない', async () => {
  const p = copied()
  await p.decide({ propose: propose(RIGHT) }, [0])
  const good = JSON.parse(readFileSync(p.file, 'utf8'))
  assert.deepEqual(Object.keys(good.rules[0]).sort(), ['again', 'id', 'kept', 'kind', 'since', 'text'])
  for (const change of [(v: typeof good) => { v.rules[0].by = '見本 花子' }, (v: typeof good) => { v.rules[0].text = '別の文' }, (v: typeof good) => { v.note = 'x' }]) {
    const v = structuredClone(good)
    change(v)
    writeFileSync(p.file, JSON.stringify(v))
    await assert.rejects(p.decide({}), /読めません/)
    assert.equal(readFileSync(p.file, 'utf8'), JSON.stringify(v))
    assert.match(rulesNotes(p.dir).join('\n'), /注意.*git で前の形に戻して/, 'said at the end of `try`, which goes on')
  }
})

test('1つやめる・全部捨てるは、命令1つ', async () => {
  const p = copied()
  await p.decide({ propose: propose(RIGHT, SHORT) }, [0, 1])
  rulesCommand(p.dir, { stop: idOf(RIGHT) })
  assert.ok(!readFileSync(p.file, 'utf8').includes(RIGHT), 'its words are gone')
  p.redraw(1)
  assert.equal(await p.decide({ propose: propose(RIGHT) }, [0]), 1, 'not proposed again')
  assert.deepEqual(readRules(p.file).rules.map(r => r.text), [SHORT])
  rulesCommand(p.dir, { forget: true })
  assert.equal(existsSync(p.file), false)
})

test('押さずに閉じたら答えなしで終える。再読み込みや、もう1枚が開いている間は終えない', async () => {
  const p = await servePressPage(() => 'page', () => ({ ok: true }), 1, 150)
  try {
    const closed = () => fetch(`${p.url}/closed`, { method: 'POST' })
    const ended = () => Promise.race([p.opened, new Promise<'open'>(r => setTimeout(() => r('open'), 400))])
    await fetch(p.url)
    await closed(); await fetch(p.url)
    assert.equal(await ended(), 'open', 'a reload')
    await fetch(p.url); await closed()
    assert.equal(await ended(), 'open', 'one more is open')
    await closed()
    assert.deepEqual(await ended(), { stopped: 'closed' })
  } finally { p.close() }
})

test('見る AI（src/look）は、覚えた決まりを読まない', () => {
  const dir = join(KIT, 'src', 'look')
  for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))) assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /lessons|look-rules/, f)
})
